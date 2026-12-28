import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { criarApi } from "../src/index.mjs";
import { PNG, TOKEN, ate, montar, msg } from "./apoio.mjs";

const DIA = new Date("2026-01-10T15:00:00Z"); const NOITE = new Date("2026-01-11T02:00:00Z");
let k; let sock; let api; let base; let alvo; let falhas = 1;
const avisos = [];
const SEGREDO = "w".repeat(40);
before(async () => {
  alvo = createServer((req, res) => { let c = ""; req.on("data", (p) => { c += p; }).on("end", () => { if (falhas-- > 0) { res.statusCode = 500; return res.end(); } avisos.push({ c, a: req.headers["x-crm-assinatura"] }); res.end(); }); });
  await new Promise((r) => alvo.listen(0, "127.0.0.1", r));
  k = await montar({ sistema: { webhook: { url: `http://127.0.0.1:${alvo.address().port}/`, segredo: SEGREDO } } });
  sock = await k.conectar();
  api = criarApi(k, { token: TOKEN, origens: "https://app.exemplo.com" });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${api.address().port}`;
});
after(async () => { api.close(); alvo.close(); api.closeAllConnections(); alvo.closeAllConnections(); await k.whatsapp.encerrar(); });
const chamar = async (metodo, caminho, corpo, { token = TOKEN, tipo, conta = "loja" } = {}) => {
  const r = await fetch(`${base}/v1/contas/${conta}${caminho}`, { method: metodo, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(tipo ? { "content-type": tipo } : {}) }, body: corpo === undefined ? undefined : tipo ? corpo : JSON.stringify(corpo) });
  const json = r.headers.get("content-type").startsWith("application/json");
  return { status: r.status, h: r.headers, d: json ? await r.json() : Buffer.from(await r.arrayBuffer()) };
};

test("campanha: só quem aceitou, no horário, até o limite, uma vez cada", async () => {
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const { contato } = await k.crm.salvarContato("loja", { nome: `Pessoa${i} Silva`, telefone: `1198000000${i}` });
    ids.push(contato.id);
    if (i) await k.crm.consentir("loja", contato.id, { concedido: true, canal: "site", versao: "v1" });
  }
  assert.deepEqual(await k.campanhas.previa("loja", {}), { total: 5, podem_receber: 4, sairam: 0, sem_consentimento: 1 });
  const c = await k.campanhas.criar("loja", { nome: "Volta", mensagem: "Oi {nome}, temos novidade" });
  await assert.rejects(k.campanhas.iniciar("outra", c.id), (e) => e.status === 404);
  assert.equal((await k.campanhas.iniciar("loja", c.id)).na_fila, 4);
  await assert.rejects(k.campanhas.iniciar("loja", c.id), (e) => e.status === 409);
  await k.crm.consentir("loja", ids[1], { concedido: false, canal: "site", versao: "v1" }); // desistiu depois de entrar na fila
  assert.equal(await k.campanhas.processar(10, NOITE), 0);
  await k.crm.salvarConta("loja", { limite_campanha_diario: 2 });
  assert.equal(await k.campanhas.processar(10, DIA), 2);
  assert.equal(await k.campanhas.processar(10, DIA), 0);
  await k.crm.salvarConta("loja", { limite_campanha_diario: 50 });
  assert.equal(await k.campanhas.processar(10, DIA), 1);
  assert.equal(await k.campanhas.processar(10, DIA), 0);
  const textos = sock.enviados.map((e) => e.conteudo.text);
  assert.equal(new Set(sock.enviados.map((e) => e.jid)).size, 3);
  assert.ok(textos.every((t) => /^Oi Pessoa[234], temos novidade\n\nResponda SAIR/.test(t)));
  const [r] = await k.campanhas.listar("loja");
  assert.deepEqual([r.status, r.enviados, r.ignorados], ["concluida", 3, 1]);
});
test("campanha: público, sem ninguém apto, falha não repete e cancelar para", async () => {
  const sem = await k.campanhas.criar("loja", { nome: "Ninguém", mensagem: "oi", segmento: { tags: ["inexistente"] } });
  await assert.rejects(k.campanhas.iniciar("loja", sem.id), (e) => e.status === 409);
  const c = await k.campanhas.criar("loja", { nome: "Falha", mensagem: "oi" });
  await k.campanhas.iniciar("loja", c.id);
  sock.falhar = new Error("rede"); await k.campanhas.processar(1, DIA); sock.falhar = null;
  await k.campanhas.cancelar("loja", c.id);
  const n = sock.enviados.length;
  await k.campanhas.processar(10, DIA);
  assert.equal(sock.enviados.length, n);
  const r = (await k.campanhas.listar("loja")).find((x) => x.id === c.id);
  assert.deepEqual([r.status, r.falhas, r.ignorados], ["cancelada", 1, 2]);
});
test("API: sem token, token de pessoa e contas separadas", async () => {
  assert.equal((await chamar("GET", "/contatos", undefined, { token: null })).status, 401);
  assert.equal((await chamar("GET", "/contatos", undefined, { token: "errado" })).status, 401);
  assert.equal((await chamar("GET", "/contatos", undefined, { conta: "nao-existe" })).status, 404);
  assert.throws(() => criarApi(k, { token: "curto" }), /32/);
  const { d } = await chamar("POST", "/tokens", { ref: "u1", nome: "Bia", papel: "atendente" });
  const p = { token: d.token };
  assert.equal((await chamar("GET", "/contatos", undefined, p)).status, 200);
  assert.equal((await chamar("GET", "/contatos", undefined, { ...p, conta: "outra" })).status, 403);
  for (const [m, c] of [["POST", "/tokens"], ["PUT", ""], ["POST", "/whatsapp/desconectar"], ["GET", "/contatos/planilha"], ["GET", "/campanhas"]]) assert.equal((await chamar(m, c, m === "GET" ? undefined : {}, p)).status, 403, c);
  assert.ok(!("qrcode" in (await chamar("GET", "/whatsapp", undefined, p)).d));
  assert.equal((await chamar("DELETE", "/contatos")).status, 405);
  assert.equal((await chamar("GET", "/xyz")).status, 404);
  assert.equal((await chamar("POST", "/contatos", "{ruim", { tipo: "application/json" })).status, 400);
  assert.equal((await chamar("POST", "/contatos", Buffer.alloc(1_100_000), { tipo: "application/json" })).status, 413);
});
test("API: contato, conversa, mensagem e arquivo de ponta a ponta", async () => {
  const novo = await chamar("POST", "/contatos", { nome: "Davi", telefone: "71 99999-1234", externo_id: "42", dados: { plano: "ouro" } });
  assert.equal(novo.d.criado, true);
  const de_novo = await chamar("POST", "/contatos", { nome: "Davi Souza", telefone: "71 99999-1234", externo_id: "42" });
  assert.deepEqual([de_novo.d.criado, de_novo.d.contato.id, de_novo.d.contato.dados.plano], [false, novo.d.contato.id, "ouro"]);
  const id = novo.d.contato.id;
  assert.equal((await chamar("PATCH", `/contatos/${id}`, { email: "x" })).status, 400);
  assert.equal((await chamar("POST", `/contatos/${id}/etapa`, { etapa: "resolvido" })).d.etapa, "resolvido");
  assert.equal((await chamar("PUT", `/contatos/${id}/tags`, { tags: ["VIP"] })).d.tags[0].nome, "VIP");
  const { d: token } = await chamar("POST", "/tokens", { ref: "u1", nome: "Bia", papel: "atendente" });
  const v = (await chamar("POST", `/contatos/${id}/conversa`)).d.id;
  // o nome vem do token: a pessoa não consegue assinar como outra, nem como robô
  const m = await chamar("POST", `/conversas/${v}/mensagens`, { texto: "Olá", autor: "bot", usuario: { nome: "Chefe" } }, { token: token.token });
  assert.equal(m.d.status, "enviada");
  assert.equal(sock.enviados.at(-1).conteudo.text, "*Bia:*\nOlá");
  const a = await chamar("POST", `/conversas/${v}/arquivos?nome=a.png&legenda=foto&usuario_nome=Rui`, PNG, { tipo: "image/png" });
  assert.equal(a.d.status, "enviada");
  const arq = await chamar("GET", `/mensagens/${a.d.id}/arquivo`);
  assert.deepEqual(arq.d, PNG);
  assert.equal(arq.h.get("x-content-type-options"), "nosniff"); assert.match(arq.h.get("content-security-policy"), /sandbox/);
  assert.equal((await chamar("GET", `/conversas/${v}/mensagens`)).d.mensagens.length, 2);
  for (const c of ["", "/etapas", "/tags", "/funil", "/resumo?dias=7", "/whatsapp", "/conversas", "/campanhas", `/contatos/${id}`, `/contatos/${id}/etapas`, `/contatos/${id}/notas`, `/contatos/${id}/exportar`, "/contatos/planilha"]) assert.equal((await chamar("GET", c)).status, 200, c);
});
test("painel: página protegida contra moldura de outros sites", async () => {
  const r = await fetch(`${base}/painel`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors https:\/\/app\.exemplo\.com$/);
  assert.equal((await fetch(`${base}/painel/painel.js`)).status, 200);
  assert.equal((await fetch(`${base}/painel/..%2f..%2fpackage.json`)).status, 404);
});
test("webhook: assinado, tenta de novo, não envia o que foi apagado", async () => {
  await k.banco.q("delete from crm.eventos");
  await k.chega(sock, msg("chegou", { de: "5581999994444@s.whatsapp.net", id: "W1" }));
  await k.avisos.entregar(); // o primeiro recebe 500
  assert.ok((await k.banco.um("select max(tentativas) as n from crm.eventos")).n >= 1);
  await k.banco.q("update crm.eventos set proxima_em = now()");
  await k.avisos.entregar();
  const x = await ate(() => avisos.find((a) => JSON.parse(a.c).tipo === "mensagem.recebida"));
  const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(x.a);
  assert.equal(v1, createHmac("sha256", SEGREDO).update(`${t}.${x.c}`).digest("hex"));
  const e = JSON.parse(x.c);
  assert.equal(e.dados.mensagem.texto, "chegou"); assert.equal(e.conta, "loja"); assert.equal(e.dados.conversa.versao, 1); assert.equal(e.dados.contato.telefone, "+5581999994444");
  assert.equal((await k.banco.um("select count(*)::int as n from crm.eventos where entregue_em is null")).n, 0);
  const n = avisos.length;
  await k.chega(sock, msg("vou apagar", { de: "5581999994444@s.whatsapp.net", id: "W2" }));
  sock.ev.emit("messages.update", [{ key: { id: "W2", remoteJid: "5581999994444@s.whatsapp.net", fromMe: false }, update: { messageStubType: 1 } }]);
  await k.whatsapp._aguardarFila("loja");
  await k.avisos.entregar();
  assert.equal(avisos.length, n);
});
