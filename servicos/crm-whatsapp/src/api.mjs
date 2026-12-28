import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { assinarToken, iguais, lerToken } from "./cripto.mjs";
import { ErroApi, ErroDesconectado, ErroWhatsapp, recusar } from "./erros.mjs";
import { MAX_ENVIO } from "./midias.mjs";
import { normalizarTelefone } from "./telefone.mjs";

const PAINEL = { "/painel": ["index.html", "text/html"], "/painel/painel.js": ["painel.js", "text/javascript"], "/painel/painel.css": ["painel.css", "text/css"] };

async function corpo(req, max) {
  const partes = [];
  let total = 0;
  for await (const p of req) {
    total += p.length;
    if (total > max) recusar("Conteúdo grande demais.", 413);
    partes.push(p);
  }
  return Buffer.concat(partes);
}
const json = async (req) => {
  const b = await corpo(req, 1_000_000);
  if (!b.length) return {};
  try {
    const v = JSON.parse(b.toString("utf8"));
    if (v && typeof v === "object") return v;
  } catch { /* cai na recusa */ }
  return recusar("O corpo precisa ser um JSON válido.");
};

/** quem: { papel: "sistema" | "admin" | "atendente", ref, nome }. "sistema" = API_TOKEN, usado só pelo seu servidor. */
export function criarApi(sistema, { token, origens = "" }) {
  if (!token || token.length < 32) throw new Error("API_TOKEN precisa ter pelo menos 32 caracteres. Gere com: npm run chaves");
  const { crm, atendimento, whatsapp, campanhas } = sistema;
  const rotas = [];
  const rota = (metodo, caminho, papeis, fn) => rotas.push({ metodo, re: new RegExp(`^/v1/contas/([^/]+)${caminho.replace(/:id/g, "([^/]+)")}$`), papeis, fn });
  const [SISTEMA, ADMIN, TODOS] = [["sistema"], ["sistema", "admin"], ["sistema", "admin", "atendente"]];
  /** no painel, o nome vem do token; o seu servidor informa quem está escrevendo */
  const autor = (r, d) => (r.quem.papel === "sistema" ? { ref: d.usuario?.ref?.toString().slice(0, 100) ?? null, nome: d.usuario?.nome?.toString().slice(0, 80) ?? null } : { ref: r.quem.ref, nome: r.quem.nome });
  const por = (r) => r.quem.nome ?? r.quem.ref ?? null;

  rota("PUT", "", SISTEMA, async (r) => crm.salvarConta(r.conta, await r.json()));
  rota("GET", "", TODOS, (r) => crm.lerConta(r.conta));
  rota("POST", "/tokens", SISTEMA, async (r) => {
    const d = await r.json();
    if (!["admin", "atendente"].includes(d.papel) || !d.ref || !d.nome) recusar("Informe ref, nome e papel (admin ou atendente).");
    const minutos = Math.min(720, Math.max(1, Math.trunc(Number(d.minutos)) || 60));
    const exp = Date.now() + minutos * 60_000;
    return { token: assinarToken(token, { conta: r.conta, ref: String(d.ref).slice(0, 100), nome: String(d.nome).slice(0, 80), papel: d.papel, exp }), expira_em: new Date(exp).toISOString() };
  });

  rota("GET", "/whatsapp", TODOS, (r) => { const { qrcode, paircode, ...s } = whatsapp.situacao(r.conta); return r.quem.papel === "atendente" ? s : { ...s, qrcode, paircode }; }); // quem lê o QR code controla o número
  rota("POST", "/whatsapp/conectar", ADMIN, async (r) => {
    const { telefone } = await r.json();
    const fone = telefone ? normalizarTelefone(telefone) ?? recusar("Telefone inválido.") : null;
    return whatsapp.conectar(r.conta, fone?.slice(1));
  });
  rota("POST", "/whatsapp/desconectar", ADMIN, (r) => whatsapp.desconectar(r.conta));

  rota("GET", "/etapas", TODOS, (r) => crm.listarEtapas(r.conta));
  rota("PUT", "/etapas", ADMIN, async (r) => crm.salvarEtapas(r.conta, await r.json()));
  rota("GET", "/tags", TODOS, (r) => crm.listarTags(r.conta));
  rota("DELETE", "/tags/:id", ADMIN, (r) => crm.apagarTag(r.conta, r.id));
  rota("GET", "/funil", TODOS, (r) => crm.funil(r.conta));
  rota("GET", "/resumo", TODOS, (r) => crm.resumo(r.conta, r.q.get("dias")));

  rota("GET", "/contatos", TODOS, (r) => crm.listarContatos(r.conta, Object.fromEntries(r.q)));
  rota("POST", "/contatos", TODOS, async (r) => crm.salvarContato(r.conta, await r.json(), { por: por(r) }));
  rota("POST", "/contatos/importar", ADMIN, async (r) => crm.importarCsv(r.conta, (await corpo(r.req, 1_000_000)).toString("utf8")));
  rota("GET", "/contatos/planilha", ADMIN, async (r) => ({ [ARQUIVO]: { mime: "text/csv; charset=utf-8", dados: Buffer.from(await crm.exportarCsv(r.conta)), nome: "contatos.csv" } }));
  rota("GET", "/contatos/:id", TODOS, (r) => crm.lerContato(r.conta, r.id));
  rota("PATCH", "/contatos/:id", TODOS, async (r) => crm.editarContato(r.conta, r.id, await r.json()));
  rota("POST", "/contatos/:id/etapa", TODOS, async (r) => crm.mudarEtapa(r.conta, r.id, (await r.json()).etapa, por(r)));
  rota("GET", "/contatos/:id/etapas", TODOS, (r) => crm.historicoEtapas(r.conta, r.id));
  rota("PUT", "/contatos/:id/tags", TODOS, async (r) => crm.definirTags(r.conta, r.id, (await r.json()).tags));
  rota("GET", "/contatos/:id/notas", TODOS, (r) => crm.listarNotas(r.conta, r.id));
  rota("POST", "/contatos/:id/notas", TODOS, async (r) => { const d = await r.json(); return crm.anotar(r.conta, r.id, d.texto, autor(r, d)); });
  rota("POST", "/contatos/:id/consentimento", TODOS, async (r) => crm.consentir(r.conta, r.id, await r.json(), por(r)));
  rota("GET", "/contatos/:id/exportar", ADMIN, (r) => crm.exportarContato(r.conta, r.id));
  rota("POST", "/contatos/:id/anonimizar", ADMIN, (r) => crm.anonimizarContato(r.conta, r.id));
  rota("POST", "/contatos/:id/conversa", TODOS, async (r) => ({ id: await atendimento.abrirConversa(r.conta, r.id) }));

  rota("GET", "/conversas", TODOS, (r) => atendimento.listarConversas(r.conta, Object.fromEntries(r.q)));
  rota("GET", "/conversas/:id/mensagens", TODOS, (r) => atendimento.listarMensagens(r.conta, r.id, Object.fromEntries(r.q)));
  rota("POST", "/conversas/:id/mensagens", TODOS, async (r) => {
    const d = await r.json();
    const bot = d.autor === "bot" && r.quem.papel === "sistema";
    const quem = autor(r, d);
    return atendimento.responder(r.conta, r.id, { texto: d.texto, responde: d.responde ?? null, chave: d.chave ? String(d.chave).slice(0, 100) : null, autor: bot ? "bot" : "equipe", se_versao: bot ? d.se_versao : null, ...quem });
  });
  rota("POST", "/conversas/:id/arquivos", TODOS, async (r) => atendimento.enviarArquivo(r.conta, r.id, {
    dados: await corpo(r.req, MAX_ENVIO), mime: r.req.headers["content-type"], nome_arquivo: r.q.get("nome") ?? "", legenda: r.q.get("legenda") ?? "", chave: r.q.get("chave")?.slice(0, 100) || null,
    ...autor(r, { usuario: { ref: r.q.get("usuario_ref"), nome: r.q.get("usuario_nome") } }),
  }));
  rota("POST", "/conversas/:id/acao", TODOS, async (r) => atendimento.agir(r.conta, r.id, (await r.json()).acao));
  rota("GET", "/mensagens/:id/arquivo", TODOS, async (r) => ({ [ARQUIVO]: await atendimento.arquivo(r.conta, r.id) }));
  rota("POST", "/mensagens/:id/editar", TODOS, async (r) => { const d = await r.json(); return atendimento.editar(r.conta, r.id, d.texto, autor(r, d)); });
  rota("POST", "/mensagens/:id/apagar", TODOS, (r) => atendimento.apagar(r.conta, r.id));
  rota("POST", "/mensagens/:id/ocultar", ADMIN, (r) => atendimento.ocultar(r.conta, r.id));
  rota("POST", "/conversas/limpar", ADMIN, (r) => atendimento.limparTodas(r.conta));
  rota("POST", "/conversas/:id/limpar", ADMIN, (r) => atendimento.limparConversa(r.conta, r.id));
  rota("POST", "/mensagens/:id/reagir", TODOS, async (r) => atendimento.reagir(r.conta, r.id, (await r.json()).emoji));

  rota("GET", "/campanhas", ADMIN, (r) => campanhas.listar(r.conta));
  rota("POST", "/campanhas", ADMIN, async (r) => campanhas.criar(r.conta, await r.json()));
  rota("POST", "/campanhas/previa", ADMIN, async (r) => campanhas.previa(r.conta, (await r.json()).segmento));
  rota("POST", "/campanhas/:id/iniciar", ADMIN, (r) => campanhas.iniciar(r.conta, r.id));
  rota("POST", "/campanhas/:id/cancelar", ADMIN, (r) => campanhas.cancelar(r.conta, r.id));

  function autenticar(req, conta) {
    const t = /^Bearer (\S+)$/.exec(req.headers.authorization ?? "")?.[1];
    if (t && iguais(t, token)) return { papel: "sistema" };
    const d = t && lerToken(token, t);
    if (!d) recusar("Token ausente, inválido ou vencido.", 401);
    if (d.conta !== conta) recusar("Este token é de outra conta.", 403);
    return d;
  }

  async function tratar(req, res) {
    const url = new URL(req.url, "http://local");
    const caminho = url.pathname.replace(/\/$/, "") || "/";
    if (req.method === "GET" && caminho === "/saude") return responder(res, 200, { ok: true });
    if (req.method === "GET" && PAINEL[caminho]) {
      const [nome, mime] = PAINEL[caminho];
      res.writeHead(200, { "content-type": `${mime}; charset=utf-8`, "cache-control": "no-cache", "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src data: blob:; media-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors ${origens || "'none'"}` });
      return res.end(await readFile(new URL(`../painel/${nome}`, import.meta.url)));
    }
    let existe = false;
    for (const x of rotas) {
      const m = x.re.exec(caminho);
      if (!m) continue;
      existe = true;
      if (x.metodo !== req.method) continue;
      const conta = decodeURIComponent(m[1]);
      const quem = autenticar(req, conta);
      if (!x.papeis.includes(quem.papel)) recusar("Sem permissão.", 403);
      if (x.metodo !== "PUT" || m[2] || !/^\/v1\/contas\/[^/]+$/.test(caminho)) await crm.lerConta(conta); // conta que não existe: 404, e não uma lista vazia
      const r = await x.fn({ req, conta, id: m[2], q: url.searchParams, quem, json: () => json(req) });
      if (r?.[ARQUIVO]) {
        const { mime, dados, nome } = r[ARQUIVO];
        // o arquivo veio de um desconhecido: nunca abre como página
        res.writeHead(200, { "content-type": mime, "content-length": dados.length, "cache-control": "private, no-store", "content-security-policy": "sandbox; default-src 'none'", "content-disposition": nome || !/^(image|audio)\//.test(mime) ? `attachment; filename="${nome ?? "arquivo.pdf"}"` : "inline" });
        return res.end(dados);
      }
      return responder(res, 200, r ?? { ok: true });
    }
    recusar(existe ? "Método não aceito." : "Endereço não encontrado.", existe ? 405 : 404);
  }
  function responder(res, status, v) {
    const b = Buffer.from(JSON.stringify(v));
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": b.length, "cache-control": "no-store" });
    res.end(b);
  }

  return createServer((req, res) => {
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    tratar(req, res).catch((e) => {
      const conhecido = e instanceof ErroApi || e instanceof ErroWhatsapp;
      if (!conhecido && !(e instanceof URIError)) console.error("[api]", e instanceof Error ? e.message : "erro"); // sem corpo nem telefone
      const status = e instanceof ErroApi ? e.status : e instanceof ErroDesconectado ? 503 : e instanceof ErroWhatsapp ? 502 : e instanceof URIError ? 400 : 500;
      if (res.headersSent) return res.destroy();
      if (status === 413) res.setHeader("connection", "close");
      responder(res, status, { erro: conhecido ? e.message : status === 400 ? "Endereço inválido." : "Erro interno.", ...(e.extra ?? {}) });
    });
  });
}
const ARQUIVO = Symbol("arquivo");
