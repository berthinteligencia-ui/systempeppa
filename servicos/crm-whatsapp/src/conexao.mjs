import makeWASocket, { Browsers, downloadMediaMessage, fetchLatestWaWebVersion, isJidBroadcast, isJidGroup, isJidNewsletter, makeCacheableSignalKeyStore } from "baileys";
import QRCode from "qrcode";
import { ErroDesconectado, ErroNumero, ErroWhatsapp } from "./erros.mjs";
import { apagarSessao, carregarSessao } from "./sessao.mjs";

/** O que fazer quando a conexão cai, pelo código informado pelo WhatsApp. */
export function acaoParaQueda(codigo, pareado) {
  switch (codigo) {
    case 515: return { acao: "reiniciar", mensagem: null }; // normal logo depois de ler o QR code
    case 401: return { acao: "esquecer", mensagem: "O aparelho foi desconectado pelo celular. Leia o QR code novamente." };
    case 403: return { acao: "parar", mensagem: "O WhatsApp recusou este número (possível bloqueio). Verifique o aplicativo no celular." };
    case 411: return { acao: "esquecer", mensagem: "Atualize o WhatsApp do celular e leia o QR code novamente." };
    case 440: return { acao: "parar", mensagem: "A conexão foi aberta em outro lugar. Mantenha só uma cópia do serviço ligada e conecte de novo." };
  }
  return pareado ? { acao: "reconectar", mensagem: null } : { acao: "esquecer", mensagem: "O código expirou antes de ser lido. Gere um novo." };
}
/** 2 s, 4 s, 8 s... até 1 min entre tentativas. */
export const esperaReconexao = (tentativa) => Math.min(2000 * 2 ** Math.min(tentativa, 5), 60_000);

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const mudo = () => {};
// só mensagens de erro, sem o objeto: o log do protocolo pode carregar telefones e chaves
const registrador = { level: "error", child: () => registrador, trace: mudo, debug: mudo, info: mudo, warn: mudo, error: (_o, m) => m && console.error("[whatsapp]", m) };
const relatar = (onde) => (e) => console.error(`[whatsapp] ${onde}:`, e instanceof Error ? e.message : "erro desconhecido");
const chaveDe = (jid, id, minha) => ({ remoteJid: jid, id, fromMe: minha });

/**
 * Conexão DIRETA: o serviço é um "aparelho conectado" do número, como o WhatsApp Web. Vive na memória deste
 * processo, então precisa de UM servidor sempre ligado (não funciona em hospedagem serverless).
 *
 * ganchos: { mensagem, historico, entrega, mudanca, reacao, situacao, sair } — quem trata o que chega.
 * abrirSocket e versao existem para os testes.
 */
export function criarWhatsapp({ banco, cripto, ganchos, abrirSocket = makeWASocket, versao = null }) {
  const sessoes = new Map();

  const situacao = (conta) => {
    const s = sessoes.get(conta);
    return { status: s?.status ?? "desconectado", qrcode: s?.qrcode ?? null, paircode: s?.paircode ?? null, numero: s?.numero ?? null, nome: s?.nome ?? null, erro: s?.erro ?? null };
  };
  const gravar = async (conta, v) => {
    const c = Object.keys(v);
    await banco.q(`update crm.contas set ${c.map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1`, [conta, ...Object.values(v)]);
    await ganchos.situacao?.(conta, v.whatsapp_status);
  };
  const nova = () => ({ status: "conectando", qrcode: null, paircode: null, numero: null, nome: null, erro: null, sock: null, pareado: false, tentativas: 0, timer: null, enviadas: new Map(), enderecos: new Map(), fila: Promise.resolve(), gravacao: Promise.resolve(), correspondencias: null });

  function fechar(s) {
    clearTimeout(s.timer);
    s.timer = null;
    const sock = s.sock;
    s.sock = null; // eventos do socket antigo passam a ser ignorados
    sock?.end(undefined);
  }

  /** Sem telefone: QR code. Com telefone (só dígitos, com DDI): código de 8 letras. */
  async function conectar(conta, telefone) {
    const atual = sessoes.get(conta);
    if (atual?.status === "conectado") return situacao(conta);
    if (atual) fechar(atual);
    const s = nova();
    sessoes.set(conta, s);
    try {
      await atual?.gravacao;
      await atual?.correspondencias?.descarregar().catch(relatar("gravar contatos"));
      await abrir(conta, s, telefone);
    } catch (e) {
      relatar("abrir")(e);
      s.status = "desconectado";
      s.erro = "Não foi possível iniciar a conexão. Confira o banco de dados e a internet do servidor.";
    }
    return situacao(conta);
  }

  async function abrir(conta, s, telefone) {
    await s.gravacao;
    await s.correspondencias?.descarregar().catch(relatar("gravar contatos"));
    const { creds, keys, salvarCreds, correspondencias } = await carregarSessao(banco, cripto, conta);
    const version = versao ?? (await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(5000) })).version; // sem rede, devolve a embutida
    if (sessoes.get(conta) !== s) return; // outra tentativa assumiu enquanto carregava
    s.correspondencias = correspondencias;
    s.pareado = Boolean(creds.account);

    const sock = abrirSocket({
      auth: { creds, keys: makeCacheableSignalKeyStore(keys, registrador) },
      version,
      logger: registrador,
      browser: Browsers.macOS("Desktop"),
      countryCode: "BR",
      markOnlineOnConnect: false, // o celular continua recebendo notificações
      syncFullHistory: true, // o resumo pode vir quase vazio; o importador guarda só as conversas recentes
      shouldSyncHistoryMessage: () => true,
      emitOwnEvents: false, // o que o sistema envia já é registrado por ele
      shouldIgnoreJid: (jid) => Boolean(isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid)),
      getMessage: async (chave) => (chave.id ? s.enviadas.get(chave.id) : undefined), // o destinatário não abriu: pede de novo
    });
    s.sock = sock;
    const vigente = () => s.sock === sock;
    const doLid = (lid) => sock.signalRepository.lidMapping.getPNForLID(lid);
    // uma coisa por vez, na ordem: uma edição só faz sentido depois da mensagem que ela edita
    const enfileirar = (onde, fn) => { s.fila = s.fila.then(fn).catch(relatar(onde)); };
    let pediuCodigo = false;

    sock.ev.on("creds.update", () => { s.gravacao = s.gravacao.then(() => (s.esquecida ? undefined : salvarCreds())).catch(relatar("salvar sessão")); });

    sock.ev.on("connection.update", async (u) => {
      if (!vigente()) return;
      try {
        if (u.qr) {
          if (telefone) {
            if (pediuCodigo) return;
            pediuCodigo = true;
            const c = await sock.requestPairingCode(telefone);
            if (vigente()) s.paircode = `${c.slice(0, 4)}-${c.slice(4)}`;
          } else {
            const img = await QRCode.toDataURL(u.qr, { margin: 1, width: 320 });
            if (vigente()) s.qrcode = img;
          }
        }
        if (u.connection === "open") {
          Object.assign(s, { status: "conectado", qrcode: null, paircode: null, erro: null, tentativas: 0, pareado: true });
          s.numero = sock.user?.id.split(/[:@]/)[0] ?? null;
          s.nome = sock.user?.name ?? null;
          await gravar(conta, { whatsapp_status: "conectado", pareado: true, whatsapp_numero: s.numero, whatsapp_nome: s.nome });
        }
        if (u.connection === "close") await tratarQueda(conta, s, u.lastDisconnect?.error?.output?.statusCode);
      } catch (e) {
        relatar("atualização da conexão")(e);
        if (telefone && !s.pareado && vigente()) {
          fechar(s);
          Object.assign(s, { status: "desconectado", erro: "O WhatsApp não aceitou gerar o código para este número. Tente pelo QR code." });
        }
      }
    });

    sock.ev.on("messaging-history.set", (pacote) => enfileirar("importar histórico", () => ganchos.historico?.(conta, pacote, () => s.numero, doLid)));
    // "append" também importa: são as mensagens que chegaram com o serviço desligado
    sock.ev.on("messages.upsert", ({ messages }) => { for (const m of messages) enfileirar("receber mensagem", () => ganchos.mensagem(conta, m, doLid)); });
    sock.ev.on("messages.update", (mudancas) => {
      for (const u of mudancas) {
        if (u.update.status) void Promise.resolve(ganchos.entrega?.(conta, u)).catch(relatar("entrega"));
        if (u.update.messageStubType || u.update.message) enfileirar("edição", () => ganchos.mudanca?.(conta, u, doLid));
      }
    });
    sock.ev.on("messages.reaction", (reacoes) => { for (const r of reacoes) enfileirar("reação", () => ganchos.reacao?.(conta, r, doLid)); });
  }

  async function tratarQueda(conta, s, codigo) {
    const { acao, mensagem } = acaoParaQueda(codigo, s.pareado);
    fechar(s);
    Object.assign(s, { qrcode: null, paircode: null, erro: mensagem });
    if (acao === "reiniciar" || acao === "reconectar") {
      s.status = "conectando";
      const tentar = () => {
        if (sessoes.get(conta) !== s) return;
        abrir(conta, s).catch((e) => {
          relatar("reconectar")(e);
          if (sessoes.get(conta) === s) s.timer = setTimeout(tentar, esperaReconexao(s.tentativas++));
        });
      };
      s.timer = setTimeout(tentar, acao === "reiniciar" ? 0 : esperaReconexao(s.tentativas++));
      if (acao === "reconectar") await gravar(conta, { whatsapp_status: "conectando" });
      return;
    }
    s.status = "desconectado";
    if (acao === "esquecer") await esquecer(conta, s);
    await gravar(conta, { whatsapp_status: "desconectado", pareado: s.pareado, ...(s.pareado ? {} : { whatsapp_numero: null, whatsapp_nome: null }) });
  }
  async function esquecer(conta, s) {
    if (s) s.esquecida = true;
    await s?.gravacao; // uma gravação em andamento traria a sessão de volta depois de apagada
    await s?.correspondencias?.descartar();
    if (s) Object.assign(s, { correspondencias: null, pareado: false });
    await apagarSessao(banco, conta);
  }

  /** Sai do WhatsApp (some da lista de aparelhos do celular) e apaga a sessão guardada. */
  async function desconectar(conta) {
    const s = sessoes.get(conta);
    sessoes.delete(conta);
    if (s?.sock) {
      const sock = s.sock;
      s.sock = null;
      await comPrazo(sock.logout(), 10_000).catch(relatar("sair"));
      sock.end(undefined);
    }
    if (s) fechar(s);
    ganchos.sair?.(conta);
    await esquecer(conta, s);
    await gravar(conta, { whatsapp_status: "desconectado", pareado: false, whatsapp_numero: null, whatsapp_nome: null });
  }

  function comPrazo(p, ms, aviso = "O WhatsApp não confirmou o envio a tempo. Confira no celular antes de enviar de novo.") {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new ErroWhatsapp(aviso)), ms); })]).finally(() => clearTimeout(t));
  }
  const conectada = (conta) => {
    const s = sessoes.get(conta);
    if (!s?.sock || s.status !== "conectado") throw new ErroDesconectado("O WhatsApp está desconectado.");
    return s;
  };

  /** destino: telefone ou endereço (jid) da conversa. Devolve o id da mensagem no WhatsApp. */
  async function enviar(conta, destino, conteudo, { citar, prazo = 30_000 } = {}) {
    const s = conectada(conta);
    const sock = s.sock;
    let jid = destino;
    if (!destino.includes("@")) {
      const numero = destino.replace(/\D/g, "");
      // pergunta ao WhatsApp o endereço certo: resolve números brasileiros com e sem o 9º dígito
      const achado = s.enderecos.has(numero) ? { jid: s.enderecos.get(numero), exists: true } : (await comPrazo(sock.onWhatsApp(numero), 30_000, "O WhatsApp não respondeu a tempo."))?.[0];
      if (!achado?.exists) throw new ErroNumero("Este número não tem WhatsApp.");
      s.enderecos.set(numero, achado.jid);
      jid = achado.jid;
    }
    const enviada = await comPrazo(
      sock.sendMessage(jid, typeof conteudo === "function" ? conteudo(jid) : conteudo, citar ? { quoted: { key: chaveDe(jid, citar.id, citar.minha), message: { conversation: citar.texto } } } : undefined),
      prazo,
    );
    const id = enviada?.key.id ?? null;
    if (id && enviada.message) {
      s.enviadas.set(id, enviada.message);
      if (s.enviadas.size > 500) s.enviadas.delete(s.enviadas.keys().next().value);
    }
    return id;
  }

  return {
    situacao, conectar, desconectar,
    enviarTexto: (conta, destino, texto, o) => enviar(conta, destino, { text: texto }, o),
    enviarArquivo: (conta, destino, a, o) => enviar(conta, destino,
      a.classe === "imagem" ? { image: a.dados, mimetype: a.mime, caption: a.legenda }
        : a.classe === "áudio" ? { audio: a.dados, mimetype: a.voz ? "audio/ogg; codecs=opus" : a.mime, ptt: a.voz }
          : { document: a.dados, mimetype: a.mime, fileName: a.nome, caption: a.legenda }, { ...o, prazo: 90_000 }),
    editar: (conta, destino, id, texto) => enviar(conta, destino, (jid) => ({ text: texto, edit: chaveDe(jid, id, true) })),
    apagar: async (conta, destino, ids) => { for (const id of ids) await enviar(conta, destino, (jid) => ({ delete: chaveDe(jid, id, true) })); },
    /** Texto vazio retira a reação. */
    reagir: (conta, destino, id, minha, emoji) => enviar(conta, destino, (jid) => ({ react: { text: emoji, key: chaveDe(jid, id, minha) } })),
    /** Detalhes visuais: nunca lançam erro. */
    async marcarLidas(conta, jid, ids) {
      const s = sessoes.get(conta);
      if (jid && ids.length && s?.sock && s.status === "conectado") await s.sock.readMessages(ids.map((id) => chaveDe(jid, id, false))).catch(relatar("marcar como lida"));
    },
    async digitando(conta, jid, sim) {
      const s = sessoes.get(conta);
      if (jid && s?.sock && s.status === "conectado") await s.sock.sendPresenceUpdate(sim ? "composing" : "paused", jid).catch(() => {});
    },
    /** Se o arquivo já saiu do servidor do WhatsApp, pede ao celular que o envie de novo. */
    async baixar(conta, ref, maxBytes) {
      const { sock } = conectada(conta);
      const ler = async () => {
        const fluxo = await downloadMediaMessage(ref, "stream", {}, { logger: registrador, reuploadRequest: sock.updateMediaMessage });
        const partes = [];
        let total = 0;
        for await (const p of fluxo) {
          total += p.length;
          if (total > maxBytes) throw new ErroWhatsapp("Arquivo grande demais.");
          partes.push(p);
        }
        return Buffer.concat(partes);
      };
      return comPrazo(ler(), 90_000, "O WhatsApp não entregou o arquivo a tempo.");
    },
    async reconectarTodas() {
      for (const { id } of await banco.q("select id from crm.contas where pareado")) if (!sessoes.has(id)) await conectar(id);
    },
    /** Ao desligar o serviço: grava o que falta, sem sair do WhatsApp. */
    async encerrar() {
      for (const [, s] of sessoes) {
        fechar(s);
        await s.fila;
        await s.gravacao;
        await s.correspondencias?.descarregar().catch(relatar("gravar contatos"));
      }
      sessoes.clear();
    },
    _aguardarFila: async (conta) => { await dormir(0); await sessoes.get(conta)?.fila; },
  };
}
