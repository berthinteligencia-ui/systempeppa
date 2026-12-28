import { BufferJSON, jidNormalizedUser } from "baileys";
import { SEM_NOME, exigirId } from "./crm.mjs";
import { ErroDesconectado, ErroWhatsapp, recusar } from "./erros.mjs";
import { extrairMensagem, textoDoConteudo } from "./extrair.mjs";
import { MAX_ENVIO, MAX_RECEBIDO, nomePdf, reconhecerArquivo } from "./midias.mjs";
import { variantesTelefone } from "./telefone.mjs";

const SAIR = /^(sair|parar|stop|descadastrar)[.!]?$/i;
const TEXTO_SAIR = "Pronto! Você não receberá mais mensagens promocionais.";
/** o WhatsApp aceita edição até 15 min (1 de folga) e exclusão por pouco mais de 2 dias */
const EDITAR_MS = 14 * 60_000;
const APAGAR_MS = 48 * 3_600_000;
/** histórico enviado pelo celular ao parear: o resto é descartado */
export const MAX_CONVERSAS = 30;
const MAX_POR_CONVERSA = 100;
const PAUSA_MS = 20_000;

/** Como o cliente recebe: o nome de quem escreveu, em negrito, na primeira linha. */
export function comEtiqueta(nome, texto) {
  const limpo = String(nome ?? "").replace(/[*_~`\s]+/g, " ").trim(); // estes sinais quebrariam o negrito
  return limpo ? `*${limpo}:*\n${texto}`.trimEnd() : texto;
}
const numeroDe = (jid) => (jid ? (/^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/.exec(jid)?.[1] ?? null) : null);

/**
 * O que acontece quando algo chega ou sai pelo WhatsApp.
 * aoReceber({ conta, mensagem_id, conversa_id, contato_id, versao, modo, texto, tipo }): gancho opcional para
 * respostas automáticas no mesmo processo. Em outro processo, use o webhook.
 */
export function criarAtendimento({ banco, cripto, crm, midias, aoReceber = null, usarWhatsapp }) {
  const importadores = new Map();
  const zap = usarWhatsapp; // função: a conexão é criada depois, porque precisa destes ganchos

  // ------------------------------------------------------------------ entrada

  /** Registra e devolve { conversa_id, contato_id, mensagem_id, nova }. null = não entra no CRM. */
  async function registrarEntrada(conta, m) {
    // o WhatsApp informa só até o segundo: mensagem recente usa o relógio do banco, para não aparecer antes da resposta
    const recente = Date.now() - m.quando.getTime() < 120_000;
    return banco.tx(async (t) => {
      // uma por vez por conta: duas primeiras mensagens ao mesmo tempo não criam dois contatos
      await t.q("select pg_advisory_xact_lock(hashtextextended('crm:' || $1, 0))", [conta]);
      const v = await acharConversa(t, conta, m.jid, m.telefone, { criar: !m.doCelular, nome: m.nome });
      if (!v) return null;
      const citada = m.citada && (await t.um("select id from crm.mensagens where conversa_id = $1 and (provedor_id = $2 or extras @> array[$2]) limit 1", [v.id, m.citada]));
      const msg = await t.um(
        `insert into crm.mensagens (conta, conversa_id, provedor_id, autor, tipo, texto_cifrado, status, resposta_a, encaminhada, criada_em)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${recente ? "clock_timestamp()" : "$10::timestamptz"}) on conflict do nothing returning id`,
        [conta, v.id, m.id, m.doCelular ? "celular" : "contato", m.tipo, cripto.cifrar(m.texto), m.doCelular ? "enviada" : "recebida", citada?.id ?? null, m.encaminhada, ...(recente ? [] : [m.quando.toISOString()])],
      );
      if (!msg) return { conversa_id: v.id, contato_id: v.contato_id, nova: false }; // o WhatsApp entrega de novo às vezes
      const c = m.doCelular
        ? await t.um("update crm.conversas set modo = 'humano', status = 'aberta', nao_lidas = 0, versao = versao + 1, ultima_mensagem_em = greatest(ultima_mensagem_em, $2) where id = $1 returning versao, modo", [v.id, m.quando.toISOString()])
        : await t.um(
            `update crm.conversas v set modo = case when v.status = 'encerrada' and a.bot_ativo then 'bot' else v.modo end, status = 'aberta', nao_lidas = nao_lidas + 1, versao = versao + 1,
               ultima_mensagem_em = greatest(ultima_mensagem_em, $2) from crm.contas a where v.id = $1 and a.id = v.conta returning v.versao, v.modo`, [v.id, m.quando.toISOString()]);
      if (m.doCelular) await crm.moverEtapa(t, conta, v.contato_id, "em_conversa", { origens: ["novo", "resolvido"] });
      else {
        // sem pedido aberto: vira pedido novo. Era a vez dele responder: volta para a equipe
        await crm.moverEtapa(t, conta, v.contato_id, "novo", { origens: ["resolvido"] });
        await crm.moverEtapa(t, conta, v.contato_id, "em_conversa", { origens: ["aguardando"] });
        await crm.avisar(t, conta, "mensagem.recebida", { mensagem_id: msg.id });
      }
      return { conversa_id: v.id, contato_id: v.contato_id, mensagem_id: msg.id, nova: true, ...c };
    });
  }

  /** Procura pelo endereço, depois pelo telefone. criar = false: conversa particular feita no celular nunca vira contato. */
  async function acharConversa(t, conta, jid, telefone, { criar, nome, origem = "WhatsApp", etapa = "novo", modo = null }) {
    let v = jid && (await t.um("select id, contato_id, jid from crm.conversas where conta = $1 and jid = $2", [conta, jid]));
    if (v) return v;
    const fones = telefone ? variantesTelefone(telefone) : [];
    let contato = fones.length ? await t.um("select id from crm.contatos where conta = $1 and anonimizado_em is null and telefone = any($2::text[]) order by array_position($2::text[], telefone) limit 1", [conta, fones]) : null;
    v = contato && (await t.um("select id, contato_id, jid from crm.conversas where conta = $1 and contato_id = $2", [conta, contato.id]));
    if (v) {
      if (jid) await t.q("update crm.conversas set jid = $2 where id = $1", [v.id, jid]);
      return v;
    }
    if (!criar || (!contato && !fones.length)) return null;
    if (!contato) {
      contato = await t.um("insert into crm.contatos (conta, nome, telefone, origem) values ($1, $2, $3, $4) returning id", [conta, (nome ?? "").trim().slice(0, 80) || SEM_NOME, fones[0], origem]);
      if (etapa) await crm.moverEtapa(t, conta, contato.id, etapa);
      await crm.avisar(t, conta, "contato.criado", { contato_id: contato.id });
    }
    return t.um("insert into crm.conversas (conta, contato_id, jid, modo) select id, $2, $3, coalesce($4, case when bot_ativo then 'bot' else 'humano' end) from crm.contas where id = $1 returning id, contato_id, jid", [conta, contato.id, jid ?? null, modo]);
  }

  async function receber(conta, bruta, telefoneDoLid) {
    const m = await extrairMensagem(bruta, telefoneDoLid);
    if (!m) return;
    const r = await registrarEntrada(conta, m);
    if (!r?.nova) return;
    // em segundo plano: um arquivo grande não atrasa as próximas mensagens
    if (m.midia) void anotarMidia(r.mensagem_id, m.midia).catch((e) => console.error("[midia] baixar:", e.message));
    if (m.doCelular) return;
    if (m.tipo === "texto" && SAIR.test(m.texto.trim())) {
      if (await crm.sairDoMarketing(conta, r.contato_id)) await responder(conta, r.conversa_id, { texto: TEXTO_SAIR, autor: "sistema" });
      return;
    }
    if (aoReceber) void Promise.resolve(aoReceber({ conta, texto: m.texto, tipo: m.tipo, ...r })).catch((e) => console.error("[aoReceber]", e instanceof Error ? e.message : "erro"));
  }

  // ------------------------------------------------------------------ mudanças em mensagens já registradas

  async function mudar(conta, chave, doCelular, telefoneDoLid, aplicar) {
    if (!chave.id || !chave.remoteJid) return false;
    const jid = jidNormalizedUser(chave.remoteJid);
    const outros = telefoneDoLid ? [chave.remoteJidAlt, jid.endsWith("@lid") ? await Promise.resolve(telefoneDoLid(jid)).catch(() => null) : null] : [];
    const jids = [jid, ...outros.filter(Boolean).map((x) => jidNormalizedUser(x))];
    return banco.tx(async (t) => {
      const m = await t.um(
        `select m.id, m.conversa_id, m.autor, m.extras, m.criada_em from crm.mensagens m join crm.conversas v on v.id = m.conversa_id
          where m.conta = $1 and (m.provedor_id = $2 or m.extras @> array[$2]) and m.apagada_em is null and ($3::text[] is null or v.jid is null or v.jid = any($3::text[])) limit 1 for update of m`,
        [conta, chave.id, telefoneDoLid ? jids : null]);
      if (!m) return false;
      await aplicar(t, m, doCelular);
      return true;
    });
  }
  /** Entregue e lida. O aviso pode chegar antes de o envio terminar de ser registrado. */
  async function entrega(conta, u) {
    const status = Number(u.update.status ?? 0); // 3 = entregue, 4 = lida, 5 = áudio ouvido
    if (status < 3 || !u.key.fromMe) return;
    for (const espera of [0, 3000, 15_000]) {
      if (espera) await new Promise((r) => setTimeout(r, espera).unref());
      if (await mudar(conta, u.key, true, null, (t, m) => (m.autor === "contato" ? null : t.q("update crm.mensagens set entrega = greatest(entrega, $2::smallint) where id = $1", [m.id, status >= 4 ? 2 : 1])))) return;
    }
  }
  /** Edição ou exclusão. Cada lado só mexe no que é seu. */
  async function mudanca(conta, u, telefoneDoLid) {
    const doCelular = u.key.fromMe === true;
    const apagada = u.update.messageStubType === 1;
    const novo = apagada ? null : textoDoConteudo(u.update.message?.editedMessage?.message);
    if (!apagada && !novo) return;
    // o que saiu por aqui leva o nome na primeira linha, que não faz parte do texto
    const texto = apagada ? "" : doCelular ? novo.texto.replace(/^\*[^*\n]+:\*\n/, "") : novo.texto;
    await mudar(conta, u.key, doCelular, telefoneDoLid, async (t, m) => {
      if ((m.autor === "contato") === doCelular || m.extras.length) return;
      await t.q(`update crm.mensagens set texto_cifrado = $2, ${apagada ? "apagada_em" : "editada_em"} = now() where id = $1`, [m.id, cripto.cifrar(texto)]);
      if (m.autor === "contato") await t.q("update crm.conversas set versao = versao + 1 where id = $1", [m.conversa_id]); // resposta automática em preparo ficou velha
    });
  }
  async function reacao(conta, r, telefoneDoLid) {
    const quem = r.reaction.key;
    if (!quem) return;
    const minha = quem.fromMe === true;
    // o endereço vem de quem reagiu, não do que a pessoa informou como alvo
    await mudar(conta, { ...r.key, remoteJid: quem.remoteJid, remoteJidAlt: quem.remoteJidAlt }, minha, telefoneDoLid, (t, m) => t.q(`update crm.mensagens set ${minha ? "reacao_equipe" : "reacao_contato"} = $2 where id = $1`, [m.id, (r.reaction.text ?? "").slice(0, 32) || null]));
  }

  // ------------------------------------------------------------------ arquivos recebidos

  const cifrarRef = (midia) => cripto.cifrar(JSON.stringify(midia.ref, BufferJSON.replacer));
  const baixando = new Map();
  let ativos = 0;
  const espera = [];
  async function anotarMidia(id, midia) {
    await banco.q("update crm.mensagens set midia_mime = $2, midia_tamanho = $3, midia_ref = $4 where id = $1", [id, midia.mime, midia.tamanho, cifrarRef(midia)]);
    if ((midia.tamanho ?? 0) > MAX_RECEBIDO) return;
    if (ativos >= 2) await new Promise((r) => espera.push(r));
    ativos += 1;
    try { await obterArquivo(id); } finally { ativos -= 1; espera.shift()?.(); }
  }
  /** Do disco ou, se ainda não foi guardado, direto do WhatsApp (e guarda). */
  function obterArquivo(id) {
    if (!baixando.has(id)) baixando.set(id, carregar(id).finally(() => baixando.delete(id)));
    return baixando.get(id);
  }
  async function carregar(id) {
    const m = await banco.um("select id, conta, midia_ref, midia_caminho from crm.mensagens where id = $1", [id]);
    if (m?.midia_caminho) return midias.ler(m.midia_caminho);
    if (!m?.midia_ref) recusar("Esta mensagem não tem arquivo.", 404);
    const dados = await zap().baixar(m.conta, JSON.parse(cripto.decifrar(m.midia_ref), BufferJSON.reviver), MAX_RECEBIDO);
    const caminho = `${m.conta}/${m.id}`;
    try {
      await midias.salvar(caminho, dados);
      const ok = await banco.um("update crm.mensagens set midia_caminho = $2 where id = $1 and apagada_em is null returning id", [m.id, caminho]);
      if (!ok) await midias.apagar(caminho); // apagada enquanto baixava: não pode sobrar cópia
    } catch (e) {
      console.error("[midia] guardar:", e.message); // quem abriu ainda recebe o arquivo
    }
    return dados;
  }

  // ------------------------------------------------------------------ saída

  const lerConversa = async (conta, id, t = banco) => (await t.um("select v.id, v.jid, v.contato_id, v.modo, v.status, v.versao, v.nao_lidas, c.telefone, c.nome from crm.conversas v join crm.contatos c on c.id = v.contato_id where v.id = $1 and v.conta = $2", [exigirId(id, "Conversa"), conta])) ?? recusar("Conversa não encontrada.", 404);

  /**
   * Registra ANTES de enviar. Se a confirmação se perder, a mensagem aparece como "falhou" e quem decide
   * reenviar é uma pessoa: repetir sozinho manda a mesma mensagem duas vezes ao cliente.
   *   autor: equipe | bot | sistema. se_versao (bot): só envia se nada mudou desde que ele leu a conversa.
   *   chave: repetir o pedido com a mesma chave devolve a primeira mensagem, sem enviar de novo.
   */
  async function despachar(conta, conversaId, { autor = "equipe", ref = null, nome = null, se_versao = null, chave = null, responde = null, texto, midia = null }, enviar) {
    const r = await banco.tx(async (t) => {
      await t.q("select id from crm.conversas where id = $1 for update", [exigirId(conversaId, "Conversa")]);
      const v = await lerConversa(conta, conversaId, t);
      if (chave) {
        const antes = await t.um("select id, status, erro from crm.mensagens where conta = $1 and chave = $2", [conta, chave]);
        if (antes) return { antes };
      }
      if (autor === "bot" && (v.modo !== "bot" || (se_versao !== null && se_versao !== v.versao))) recusar(v.modo === "bot" ? "Chegou mensagem nova: leia a conversa de novo antes de responder." : "A equipe assumiu esta conversa.", 409, { versao: v.versao, modo: v.modo });
      let citar = null;
      if (responde) {
        const m = await t.um("select id, provedor_id, autor, texto_cifrado from crm.mensagens where id = $1 and conversa_id = $2 and apagada_em is null", [exigirId(responde, "Mensagem"), v.id]);
        if (!m?.provedor_id) recusar("Não dá para responder a esta mensagem.");
        citar = { linha: m.id, id: m.provedor_id, minha: m.autor !== "contato", texto: cripto.decifrar(m.texto_cifrado) };
      }
      const { id } = await t.um(
        "insert into crm.mensagens (conta, conversa_id, autor, autor_ref, autor_nome, tipo, texto_cifrado, status, chave, resposta_a) values ($1, $2, $3, $4, $5, $6, $7, 'enviando', $8, $9) returning id",
        [conta, v.id, autor, ref, nome, midia ? "midia" : "texto", cripto.cifrar(texto), chave, citar?.linha ?? null]);
      if (autor === "equipe") {
        await t.q("update crm.conversas set modo = 'humano', status = 'aberta', nao_lidas = 0, versao = versao + 1, ultima_mensagem_em = now() where id = $1", [v.id]);
      } else await t.q("update crm.conversas set ultima_mensagem_em = now(), nao_lidas = case when $2 = 'bot' then 0 else greatest(nao_lidas - 1, 0) end where id = $1", [v.id, autor]);
      if (autor !== "sistema") await crm.moverEtapa(t, conta, v.contato_id, "em_conversa", { origens: ["novo", "resolvido"] });
      return { id, citar, destino: v.jid ?? v.telefone };
    });
    if (r.antes) return { ...r.antes, repetida: true };
    try {
      if (midia) {
        const caminho = `${conta}/${r.id}`; // guarda antes: aparece na conversa mesmo se o envio falhar
        await midias.salvar(caminho, midia.dados);
        await banco.q("update crm.mensagens set midia_mime = $2, midia_tamanho = $3, midia_caminho = $4 where id = $1", [r.id, midia.mime, midia.dados.length, caminho]);
      }
      const { id, extras = [] } = await enviar(r.destino, r.citar ? { citar: r.citar } : {});
      await banco.q("update crm.mensagens set status = 'enviada', provedor_id = $2, extras = $3 where id = $1", [r.id, id, extras.filter(Boolean)]);
      return { id: r.id, status: "enviada" };
    } catch (e) {
      if (!(e instanceof ErroWhatsapp)) console.error("[atendimento] enviar:", e instanceof Error ? e.message : "erro");
      const erro = e instanceof ErroWhatsapp ? e.message : "Não foi possível enviar a mensagem.";
      await banco.q("update crm.mensagens set status = 'falhou', erro = $2 where id = $1", [r.id, erro.slice(0, 300)]);
      return { id: r.id, status: "falhou", erro, desconectado: e instanceof ErroDesconectado };
    }
  }

  async function responder(conta, conversaId, d) {
    const texto = String(d.texto ?? "").trim();
    if (!texto || texto.length > 4000) recusar("Escreva a mensagem, com no máximo 4.000 letras.");
    if (d.autor === "bot" && !Number.isInteger(d.se_versao)) recusar("Mensagem do robô precisa de se_versao, a versão da conversa que ele leu.");
    return despachar(conta, conversaId, { ...d, texto }, async (destino, o) => ({ id: await zap().enviarTexto(conta, destino, d.autor === "sistema" ? texto : comEtiqueta(d.nome, texto), o) }));
  }

  async function enviarArquivo(conta, conversaId, { dados, mime, nome_arquivo = "", legenda = "", ...d }) {
    if (!dados?.length || dados.length > MAX_ENVIO) recusar("O arquivo precisa ter até 16 MB.");
    const tipo = reconhecerArquivo(dados, mime) ?? recusar("Envie uma imagem (JPG ou PNG), um PDF ou um áudio.");
    const leg = String(legenda).trim().slice(0, 1000);
    const arquivo = tipo.classe === "documento" ? nomePdf(nome_arquivo) : "";
    const texto = [`[${tipo.classe}]`, arquivo, leg].filter(Boolean).join(" ");
    return despachar(conta, conversaId, { ...d, texto, midia: { mime: tipo.mime, dados } }, async (destino, o) => {
      // áudio não aceita legenda: o nome de quem envia vai em uma mensagem antes
      const extras = tipo.classe === "áudio" && (d.nome || leg) ? [await zap().enviarTexto(conta, destino, comEtiqueta(d.nome, leg || "Enviou um áudio."))] : [];
      return { id: await zap().enviarArquivo(conta, destino, { ...tipo, dados, nome: arquivo, legenda: comEtiqueta(d.nome, leg) }, o), extras };
    });
  }

  /** Primeira mensagem para quem ainda não escreveu. */
  async function abrirConversa(conta, contatoId) {
    return banco.tx(async (t) => {
      await t.q("select pg_advisory_xact_lock(hashtextextended('crm:' || $1, 0))", [conta]);
      const c = await crm.lerContato(conta, contatoId, t);
      return (await acharConversa(t, conta, null, c.telefone, { criar: true, modo: "humano" })).id;
    });
  }

  // ------------------------------------------------------------------ leitura e ações

  const lerMensagem = async (conta, id) => {
    const m = await banco.um("select m.*, v.jid, c.telefone from crm.mensagens m join crm.conversas v on v.id = m.conversa_id join crm.contatos c on c.id = v.contato_id where m.id = $1 and m.conta = $2", [exigirId(id, "Mensagem"), conta]);
    return m ?? recusar("Mensagem não encontrada.", 404);
  };
  const noWhatsapp = (m) => m.provedor_id && !m.apagada_em && m.status !== "falhou";
  const idade = (m) => Date.now() - new Date(m.criada_em).getTime();

  /** Só do CRM. id = null: todas as conversas da conta. Os contatos ficam. */
  const limpar = (conta, id) => banco.tx(async (t) => {
    await t.q("select pg_advisory_xact_lock(hashtextextended('crm:' || $1, 0))", [conta]);
    const l = await t.q("update crm.mensagens set texto_cifrado = $3, apagada_em = coalesce(apagada_em, now()), oculta = true where conta = $1 and ($2::uuid is null or conversa_id = $2) and not oculta and status <> 'enviando' returning id", [conta, id, cripto.cifrar("")]);
    // aberta e nunca usada: não há mensagem para proteger, sai de vez
    await t.q("delete from crm.conversas v where conta = $1 and ($2::uuid is null or id = $2) and not exists (select 1 from crm.mensagens m where m.conversa_id = v.id)", [conta, id]);
    await t.q("update crm.conversas set nao_lidas = 0, versao = versao + 1 where conta = $1 and ($2::uuid is null or id = $2)", [conta, id]);
    return { apagadas: l.length };
  });

  const api = {
    receber, entrega, mudanca, reacao, responder, enviarArquivo, abrirConversa, obterArquivo, lerConversa,

    async listarConversas(conta, { busca = "", status = "", limite = 60 } = {}) {
      const b = String(busca).trim().slice(0, 80).replace(/[\\%_]/g, "\\$&");
      const linhas = await banco.q(
        `select v.id, v.contato_id, c.nome, c.telefone, v.modo, v.status, v.nao_lidas, v.versao, v.ultima_mensagem_em, e.slug as etapa, u.texto_cifrado, u.autor as ultimo_autor
           from crm.conversas v join crm.contatos c on c.id = v.contato_id left join crm.etapas e on e.id = c.etapa_id
           left join lateral (select texto_cifrado, autor from crm.mensagens m where m.conversa_id = v.id and not m.oculta order by criada_em desc limit 1) u on true
          where v.conta = $1 and ($2 = '' or c.nome ilike '%' || $2 || '%' or c.telefone like '%' || $2 || '%') and ($3 = '' or v.status = $3)
            and (u.autor is not null or not exists (select 1 from crm.mensagens m where m.conversa_id = v.id)) -- apagada do CRM sai da lista até chegar mensagem nova
          order by v.ultima_mensagem_em desc limit $4`, [conta, b, String(status), Math.min(200, Math.max(1, Math.trunc(Number(limite)) || 60))]);
      return linhas.map(({ texto_cifrado, ...l }) => ({ ...l, ultima: texto_cifrado ? cripto.decifrar(texto_cifrado).slice(0, 120) : "" }));
    },
    /** As mais recentes, em ordem de leitura. antes = data da mais antiga já carregada. */
    async listarMensagens(conta, id, { antes = null, limite = 100 } = {}) {
      const conversa = await lerConversa(conta, id);
      if (antes && Number.isNaN(Date.parse(antes))) recusar("antes: data inválida.");
      const linhas = await banco.q(
        `select id, autor, autor_nome, tipo, texto_cifrado, status, erro, entrega, resposta_a, encaminhada, reacao_contato, reacao_equipe, editada_em, apagada_em, midia_mime, criada_em
           from crm.mensagens where conversa_id = $1 and not oculta and ($2::timestamptz is null or criada_em < $2) order by criada_em desc limit $3`, [conversa.id, antes, Math.min(200, Math.max(1, Math.trunc(Number(limite)) || 100))]);
      return { conversa, mensagens: linhas.reverse().map(({ texto_cifrado, ...m }) => ({ ...m, texto: cripto.decifrar(texto_cifrado) })) };
    },
    async agir(conta, id, acao) {
      const v = await lerConversa(conta, id);
      if (acao === "digitando") return void (await zap().digitando(conta, v.jid, true));
      const sql = {
        ler: "nao_lidas = 0",
        encerrar: "status = 'encerrada', nao_lidas = 0, versao = versao + 1",
        assumir: "modo = 'humano', status = 'aberta', versao = versao + 1",
        devolver: "modo = 'bot', status = 'aberta'",
      }[acao] ?? recusar("Ação desconhecida. Use ler, encerrar, assumir, devolver ou digitando.");
      if (acao === "ler" && v.nao_lidas) {
        const ids = await banco.q("select provedor_id from crm.mensagens where conversa_id = $1 and autor = 'contato' and provedor_id is not null order by criada_em desc limit $2", [v.id, Math.min(v.nao_lidas, 50)]);
        await zap().marcarLidas(conta, v.jid, ids.map((x) => x.provedor_id));
      }
      await banco.tx(async (t) => {
        await t.q(`update crm.conversas set ${sql} where id = $1`, [v.id]);
        if (acao === "encerrar") await crm.moverEtapa(t, conta, v.contato_id, "resolvido", { origens: ["novo", "em_conversa", "aguardando", "em_analise"] });
      });
    },
    // o WhatsApp vem antes do banco: se ele recusar, a tela continua mostrando a verdade
    async editar(conta, id, texto, quem) {
      const m = await lerMensagem(conta, id);
      const novo = String(texto ?? "").trim();
      if (!novo || novo.length > 4000) recusar("Escreva a mensagem, com no máximo 4.000 letras.");
      if (!noWhatsapp(m) || m.autor !== "equipe" || m.tipo !== "texto" || idade(m) > EDITAR_MS || (quem?.ref && m.autor_ref !== quem.ref)) recusar("Só quem enviou pode editar, até 15 minutos depois do envio.");
      await zap().editar(conta, m.jid ?? m.telefone, m.provedor_id, comEtiqueta(m.autor_nome, novo));
      await banco.q("update crm.mensagens set texto_cifrado = $2, editada_em = now() where id = $1", [m.id, cripto.cifrar(novo)]);
    },
    async apagar(conta, id) {
      const m = await lerMensagem(conta, id);
      if (!noWhatsapp(m) || m.autor === "contato" || idade(m) > APAGAR_MS) recusar("Esta mensagem não pode mais ser apagada para o cliente.");
      await zap().apagar(conta, m.jid ?? m.telefone, [m.provedor_id, ...m.extras]);
      await banco.q("update crm.mensagens set texto_cifrado = $2, apagada_em = now() where id = $1", [m.id, cripto.cifrar("")]);
    },
    /** Só do CRM: continua no celular dos dois lados. Não tem volta. */
    async ocultar(conta, id) {
      const m = await lerMensagem(conta, id);
      if (m.status === "enviando") recusar("Espere a mensagem terminar de ser enviada.", 409);
      await banco.q("update crm.mensagens set texto_cifrado = $2, apagada_em = coalesce(apagada_em, now()), oculta = true where id = $1", [m.id, cripto.cifrar("")]);
    },
    limparConversa: async (conta, id) => limpar(conta, (await lerConversa(conta, id)).id),
    limparTodas: (conta) => limpar(conta, null),
    async reagir(conta, id, emoji) {
      const m = await lerMensagem(conta, id);
      if (typeof emoji !== "string" || emoji.length > 16 || (emoji && !/\p{Extended_Pictographic}/u.test(emoji))) recusar("Reação inválida.");
      if (!noWhatsapp(m)) recusar("Não é possível reagir a esta mensagem.");
      await zap().reagir(conta, m.jid ?? m.telefone, m.provedor_id, m.autor !== "contato", emoji);
      await banco.q("update crm.mensagens set reacao_equipe = $2 where id = $1", [m.id, emoji || null]);
    },
    arquivo: async (conta, id) => { const m = await lerMensagem(conta, id); if (!m.midia_mime) recusar("Esta mensagem não tem arquivo.", 404); return { mime: m.midia_mime, dados: await obterArquivo(m.id) }; },

    // ---------------------------------------------------------------- histórico do celular
    /** Uma pausa entre pacotes decide quais são as conversas mais recentes. Não aciona robô nem avisos de mensagem. */
    async historico(conta, pacote, proprioNumero, telefoneDoLid) {
      if (!importadores.has(conta)) importadores.set(conta, { conversas: new Map(), nomes: new Map(), escolhidas: new Set(), timer: null, desde: null });
      const h = importadores.get(conta);
      const mapa = new Map((pacote.lidPnMappings ?? []).map((x) => [x.lid, x.pn]));
      const resolver = async (lid) => mapa.get(lid) ?? (await telefoneDoLid(lid));
      for (const bruta of pacote.messages ?? []) {
        if (!bruta.key) continue;
        const m = await extrairMensagem(bruta, resolver);
        if (!m?.telefone) continue;
        const lista = h.conversas.get(m.telefone) ?? [];
        lista.push(m);
        if (lista.length >= MAX_POR_CONVERSA * 3) lista.sort((a, b) => a.quando - b.quando).splice(0, lista.length - MAX_POR_CONVERSA);
        h.conversas.set(m.telefone, lista);
        if (m.nome && !h.nomes.has(m.telefone)) h.nomes.set(m.telefone, m.nome);
      }
      for (const c of pacote.contacts ?? []) {
        const nome = (c.name || c.notify || c.verifiedName)?.trim();
        const fone = numeroDe(c.phoneNumber) ?? numeroDe(c.id) ?? numeroDe(mapa.get(c.id));
        if (nome && fone) h.nomes.set(fone, nome);
      }
      h.desde ??= Date.now();
      clearTimeout(h.timer);
      h.timer = setTimeout(() => void api.gravarHistorico(conta, proprioNumero()).catch((e) => console.error("[historico]", e.message)), Math.max(0, Math.min(PAUSA_MS, h.desde + 90_000 - Date.now())));
      h.timer.unref?.();
    },
    async gravarHistorico(conta, proprio) {
      const h = importadores.get(conta);
      if (!h) return 0;
      clearTimeout(h.timer);
      const lote = h.conversas;
      Object.assign(h, { conversas: new Map(), desde: null, timer: null });
      lote.delete(proprio ?? ""); // anotações do número para ele mesmo
      for (const l of lote.values()) l.sort((a, b) => a.quando - b.quando);
      const recentes = [...lote].sort(([, a], [, b]) => b.at(-1).quando - a.at(-1).quando);
      for (const [fone] of recentes) if (h.escolhidas.size < MAX_CONVERSAS) h.escolhidas.add(fone);
      let n = 0;
      for (const [fone, todas] of recentes) {
        if (!h.escolhidas.has(fone)) continue;
        const msgs = todas.slice(-MAX_POR_CONVERSA);
        await banco.tx(async (t) => {
          await t.q("select pg_advisory_xact_lock(hashtextextended('crm:' || $1, 0))", [conta]);
          // contato antigo entra fora do funil e com a equipe: o robô não responde histórico
          const v = await acharConversa(t, conta, msgs.at(-1).jid, fone, { criar: true, nome: h.nomes.get(fone), origem: "WhatsApp (histórico)", etapa: null, modo: "humano" });
          for (const m of msgs) {
            const r = await t.um(
              `insert into crm.mensagens (conta, conversa_id, provedor_id, autor, tipo, texto_cifrado, status, criada_em, midia_mime, midia_tamanho, midia_ref)
                 values ($1, $2, $3, $4, $5, $6, $7, least($8::timestamptz, now()), $9, $10, $11) on conflict do nothing returning id`,
              [conta, v.id, m.id, m.doCelular ? "celular" : "contato", m.tipo, cripto.cifrar(m.texto), m.doCelular ? "enviada" : "recebida", m.quando.toISOString(), m.midia?.mime ?? null, m.midia?.tamanho ?? null, m.midia ? cifrarRef(m.midia) : null]);
            if (r) n += 1;
          }
          await t.q("update crm.conversas v set ultima_mensagem_em = coalesce((select max(criada_em) from crm.mensagens m where m.conversa_id = v.id), ultima_mensagem_em) where id = $1", [v.id]);
        });
      }
      // o nome pode chegar em um pacote posterior ao das mensagens
      for (const fone of h.escolhidas) if (h.nomes.get(fone)) await banco.q("update crm.contatos set nome = $3 where conta = $1 and telefone = any($2::text[]) and nome = $4 and anonimizado_em is null", [conta, variantesTelefone(fone), h.nomes.get(fone).slice(0, 80), SEM_NOME]);
      console.log(`[historico] ${n} mensagem(ns), ${h.escolhidas.size} conversa(s)`); // só quantidades
      return n;
    },
    sair(conta) { clearTimeout(importadores.get(conta)?.timer); importadores.delete(conta); },

    // ---------------------------------------------------------------- rotinas
    async limparMidias() {
      for (const { caminho } of await banco.q("select caminho from crm.midias_apagar order by criada_em limit 100")) {
        await midias.apagar(caminho);
        await banco.q("delete from crm.midias_apagar where caminho = $1", [caminho]);
      }
    },
    /** Ao ligar: o que ficou no meio do caminho não é reenviado. */
    recuperar: () => banco.q("update crm.mensagens set status = 'falhou', erro = 'O serviço reiniciou durante o envio. Confira no celular antes de enviar de novo.' where status = 'enviando'"),
  };
  return api;
}
