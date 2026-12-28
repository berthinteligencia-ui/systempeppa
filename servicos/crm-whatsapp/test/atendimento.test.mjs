import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { PNG, ate, montar, msg } from "./apoio.mjs";

let k; let sock;
const chamadas = [];
before(async () => { k = await montar({ sistema: { aoReceber: (d) => { chamadas.push(d); } } }); sock = await k.conectar(); });
after(() => k.whatsapp.encerrar());
const conversas = () => k.atendimento.listarConversas("loja");
const ultima = async (id) => (await k.atendimento.listarMensagens("loja", id)).mensagens.at(-1);

test("mensagem nova cria contato no funil, cifra o texto, ignora repetição e grupo", async () => {
  const m = msg("Olá, quero saber o preço");
  await k.chega(sock, m); await k.chega(sock, m);
  await k.chega(sock, msg("no grupo", { de: "1-2@g.us" }));
  const l = await conversas();
  assert.equal(l.length, 1);
  assert.equal(l[0].nao_lidas, 1);
  assert.equal(l[0].etapa, "novo");
  assert.equal(l[0].nome, "Ana");
  assert.equal(l[0].ultima, "Olá, quero saber o preço");
  const cru = (await k.banco.q("select texto_cifrado from crm.mensagens"))[0].texto_cifrado;
  assert.ok(cru.startsWith("v1:") && !cru.includes("preço"));
  assert.equal(chamadas.length, 1);
});
test("mesma pessoa sem o 9º dígito ou por LID continua na mesma conversa", async () => {
  await k.chega(sock, msg("sem o nove", { de: "551187654321@s.whatsapp.net" }));
  sock.lids["777@lid"] = "5511987654321:0@s.whatsapp.net";
  await k.chega(sock, msg("por lid", { de: "777@lid" }));
  const l = await conversas();
  assert.equal(l.length, 1);
  assert.equal(l[0].nao_lidas, 3);
});
test("duas primeiras mensagens ao mesmo tempo criam um contato só", async () => {
  await Promise.all([1, 2].map((i) => k.atendimento.receber("loja", msg(`oi ${i}`, { de: "5521999990000@s.whatsapp.net" }), async () => null)));
  assert.equal((await k.crm.listarContatos("loja", { busca: "21999990000" })).total, 1);
});
test("resposta: nome na primeira linha, etapa anda, chave repetida não envia de novo", async () => {
  const [c] = (await conversas()).filter((x) => x.telefone === "+5511987654321");
  const antes = sock.enviados.length;
  const a = await k.atendimento.responder("loja", c.id, { texto: "Custa 10", nome: "Bia", ref: "u1", chave: "p1" });
  const b = await k.atendimento.responder("loja", c.id, { texto: "Custa 10", nome: "Bia", ref: "u1", chave: "p1" });
  assert.equal(a.status, "enviada");
  assert.equal(b.id, a.id); assert.equal(b.repetida, true);
  assert.equal(sock.enviados.length, antes + 1);
  assert.deepEqual(sock.enviados.at(-1).conteudo, { text: "*Bia:*\nCusta 10" });
  assert.equal(sock.enviados.at(-1).jid, "777@lid");
  assert.equal((await k.crm.lerContato("loja", c.contato_id)).etapa, "em_conversa");
});
test("entrega, reação, edição e exclusão dos dois lados", async () => {
  const [c] = (await conversas()).filter((x) => x.telefone === "+5511987654321");
  const m = await ultima(c.id);
  const { provedor_id } = await k.banco.um("select provedor_id from crm.mensagens where id = $1", [m.id]);
  const key = { id: provedor_id, remoteJid: "777@lid", fromMe: true };
  sock.ev.emit("messages.update", [{ key, update: { status: 4 } }]);
  await ate(async () => (await ultima(c.id)).entrega === 2);
  sock.ev.emit("messages.update", [{ key, update: { status: 3 } }]); // atrasado: não volta atrás
  sock.ev.emit("messages.reaction", [{ key, reaction: { text: "👍", key: { remoteJid: "777@lid", fromMe: false } } }]);
  await k.whatsapp._aguardarFila("loja");
  assert.equal((await ultima(c.id)).reacao_contato, "👍");
  assert.equal((await ultima(c.id)).entrega, 2);
  await k.atendimento.editar("loja", m.id, "Custa 12", { ref: "u1" });
  assert.equal(sock.enviados.at(-1).conteudo.text, "*Bia:*\nCusta 12");
  await assert.rejects(k.atendimento.editar("loja", m.id, "x", { ref: "u2" }), /Só quem enviou/);
  await k.atendimento.reagir("loja", m.id, "❤️");
  await k.atendimento.apagar("loja", m.id);
  const depois = await ultima(c.id);
  assert.ok(depois.apagada_em); assert.equal(depois.texto, ""); assert.equal(depois.reacao_equipe, null);

  await k.chega(sock, msg("errei", { de: "777@lid", id: "DELE" }));
  // outra pessoa não consegue mudar a mensagem dele
  sock.ev.emit("messages.update", [{ key: { id: "DELE", remoteJid: "5599999999999@s.whatsapp.net", fromMe: false }, update: { message: { editedMessage: { message: { conversation: "golpe" } } } } }]);
  await k.whatsapp._aguardarFila("loja");
  assert.equal((await ultima(c.id)).texto, "errei");
  sock.ev.emit("messages.update", [{ key: { id: "DELE", remoteJid: "777@lid", fromMe: false }, update: { message: { editedMessage: { message: { conversation: "acertei" } } } } }]);
  await k.whatsapp._aguardarFila("loja");
  assert.equal((await ultima(c.id)).texto, "acertei");
});
test("falha no envio aparece como falhou e não é reenviada", async () => {
  const { contato } = await k.crm.salvarContato("loja", { nome: "Caio", telefone: "31988887777" });
  const id = await k.atendimento.abrirConversa("loja", contato.id);
  sock.falhar = new Error("rede");
  const r = await k.atendimento.responder("loja", id, { texto: "oi", nome: "Bia" });
  sock.falhar = null;
  assert.equal(r.status, "falhou");
  const n = sock.enviados.length;
  await k.atendimento.recuperar();
  assert.equal(sock.enviados.length, n);
  sock.semWhatsapp.push("5532988887777");
  const d = await k.crm.salvarContato("loja", { nome: "Sem zap", telefone: "32988887777" });
  const s = await k.atendimento.responder("loja", await k.atendimento.abrirConversa("loja", d.contato.id), { texto: "oi" });
  assert.match(s.erro, /não tem WhatsApp/);
});
test("robô: precisa da versão, perde para mensagem nova e para a equipe", async () => {
  await k.crm.salvarConta("loja", { bot_ativo: true });
  const de = "5541999991111@s.whatsapp.net";
  await k.chega(sock, msg("oi", { de }));
  const d = await ate(() => chamadas.find((x) => x.texto === "oi" && x.modo === "bot"));
  const bot = (texto, se_versao) => k.atendimento.responder("loja", d.conversa_id, { texto, autor: "bot", se_versao });
  await assert.rejects(bot("sem versão"), /se_versao/);
  await k.chega(sock, msg("mais uma coisa", { de }));
  await assert.rejects(bot("velha", d.versao), (e) => e.status === 409 && e.extra.versao === d.versao + 1);
  assert.equal((await bot("resposta", d.versao + 1)).status, "enviada");
  await k.chega(sock, msg("deixa comigo", { de, minha: true })); // alguém respondeu pelo celular
  const v = await k.atendimento.lerConversa("loja", d.conversa_id);
  assert.equal(v.modo, "humano");
  await assert.rejects(bot("atrasada", v.versao), (e) => e.status === 409);
  await k.atendimento.agir("loja", d.conversa_id, "encerrar");
  await k.chega(sock, msg("voltei", { de }));
  assert.equal((await k.atendimento.lerConversa("loja", d.conversa_id)).modo, "bot");
  await k.crm.salvarConta("loja", { bot_ativo: false });
});
test("funil de atendimento: só cadastro, pedido novo, resposta, aguardando, resolvido e reabertura", async () => {
  const de = "5571988887777@s.whatsapp.net";
  const { contato } = await k.crm.salvarContato("loja", { nome: "Func", telefone: "71988887777", externo_id: "func-1", etapa: null });
  const etapa = async () => (await k.crm.lerContato("loja", contato.id)).etapa;
  assert.equal(await etapa(), null);
  await k.chega(sock, msg("preciso do contracheque", { de }));
  assert.equal(await etapa(), "novo");
  const v = (await conversas()).find((x) => x.contato_id === contato.id);
  await k.atendimento.responder("loja", v.id, { texto: "já vejo" });
  assert.equal(await etapa(), "em_conversa");
  await k.crm.mudarEtapa("loja", contato.id, "em_analise");
  await k.chega(sock, msg("ok", { de }));
  assert.equal(await etapa(), "em_analise");
  await k.crm.mudarEtapa("loja", contato.id, "aguardando");
  await k.chega(sock, msg("segue o documento", { de }));
  assert.equal(await etapa(), "em_conversa");
  await k.atendimento.agir("loja", v.id, "encerrar");
  assert.equal(await etapa(), "resolvido");
  await k.chega(sock, msg("mais uma dúvida", { de }));
  assert.equal(await etapa(), "novo");
  await k.crm.salvarContato("loja", { nome: "Func", telefone: "71988887777", externo_id: "func-1", etapa: null });
  assert.equal(await etapa(), "novo"); // importar de novo não mexe no pedido
});
test("apagar só do CRM: some da tela, apaga o texto, não volta se o WhatsApp reenviar, e limpar a conversa toda", async () => {
  const de = "5571977776666@s.whatsapp.net";
  const m1 = msg("segredo", { de });
  await k.chega(sock, m1); await k.chega(sock, msg("fica", { de }));
  const v = (await conversas()).find((x) => x.telefone === "+5571977776666");
  const ler = async () => (await k.atendimento.listarMensagens("loja", v.id)).mensagens;
  const alvo = (await ler())[0];
  const antes = sock.enviados.length;
  await k.atendimento.ocultar("loja", alvo.id);
  assert.deepEqual((await ler()).map((x) => x.texto), ["fica"]);
  assert.equal(k.cripto?.decifrar((await k.banco.um("select texto_cifrado from crm.mensagens where id = $1", [alvo.id])).texto_cifrado) ?? "", "");
  await k.chega(sock, m1);
  assert.equal((await ler()).length, 1);
  await assert.rejects(k.atendimento.ocultar("outra", alvo.id), (e) => e.status === 404);
  await assert.rejects(k.atendimento.limparConversa("outra", v.id), (e) => e.status === 404);
  assert.equal((await k.atendimento.limparConversa("loja", v.id)).apagadas, 1);
  assert.equal((await ler()).length, 0);
  assert.equal((await conversas()).some((x) => x.id === v.id), false); // sai da lista
  assert.equal(sock.enviados.length, antes); // nada foi enviado ao WhatsApp
  await k.chega(sock, msg("nova", { de }));
  assert.deepEqual((await ler()).map((x) => x.texto), ["nova"]);
  assert.equal((await conversas()).find((x) => x.id === v.id).ultima, "nova"); // e volta com mensagem nova
});
test("apagar todas as conversas: só da própria conta, contatos ficam, conversa vazia some", async () => {
  await k.crm.salvarConta("terceira", {});
  const o = (await k.crm.salvarContato("terceira", { nome: "De outra", telefone: "71966665555" })).contato;
  await k.atendimento.abrirConversa("terceira", o.id);
  const n = (await k.crm.salvarContato("loja", { nome: "Vazia", telefone: "71966664444" })).contato;
  await k.atendimento.abrirConversa("loja", n.id);
  const contatos = (await k.crm.listarContatos("loja")).total;
  assert.ok((await conversas()).length > 1);
  await k.atendimento.limparTodas("loja");
  assert.equal((await conversas()).length, 0);
  assert.equal((await k.crm.listarContatos("loja")).total, contatos);
  assert.equal((await k.atendimento.listarConversas("terceira")).length, 1);
  await k.chega(sock, msg("voltei", { de: "5571977776666@s.whatsapp.net" }));
  assert.equal((await conversas()).length, 1);
});
test("conversa particular iniciada no celular não vira contato", async () => {
  await k.chega(sock, msg("mãe, chego às 8", { de: "5551999992222@s.whatsapp.net", minha: true }));
  assert.equal((await k.crm.listarContatos("loja", { busca: "51999992222" })).total, 0);
});
test("arquivo: envia, abre, e apagar a mensagem remove a cópia guardada", async () => {
  const [c] = await conversas();
  await assert.rejects(k.atendimento.enviarArquivo("loja", c.id, { dados: Buffer.from("<html>nada disso</html>"), mime: "image/png" }), /imagem/);
  const r = await k.atendimento.enviarArquivo("loja", c.id, { dados: PNG, mime: "image/png", legenda: "veja", nome: "Bia" });
  assert.equal(r.status, "enviada");
  assert.equal(sock.enviados.at(-1).conteudo.caption, "*Bia:*\nveja");
  assert.deepEqual((await k.atendimento.arquivo("loja", r.id)).dados, PNG);
  assert.equal(k.midias.m.size, 1);
  await k.atendimento.apagar("loja", r.id);
  await k.atendimento.limparMidias();
  assert.equal(k.midias.m.size, 0);
  await assert.rejects(k.atendimento.arquivo("loja", r.id), (e) => e.status === 404);
});
test("contas separadas: uma não lê nem mexe na outra", async () => {
  const [c] = await conversas();
  const m = await ultima(c.id);
  const nega = (p) => assert.rejects(p, (e) => e.status === 404);
  await nega(k.atendimento.listarMensagens("outra", c.id));
  await nega(k.atendimento.responder("outra", c.id, { texto: "oi" }));
  await nega(k.atendimento.reagir("outra", m.id, "👍"));
  await nega(k.crm.lerContato("outra", c.contato_id));
  await nega(k.crm.editarContato("outra", c.contato_id, { nome: "x" }));
  await nega(k.crm.mudarEtapa("outra", c.contato_id, "resolvido", null));
  await nega(k.crm.definirTags("outra", c.contato_id, ["a"]));
  await nega(k.crm.anonimizarContato("outra", c.contato_id));
  assert.equal((await k.crm.listarContatos("outra")).total, 0);
});
test("SAIR: confirma uma vez e tira das campanhas", async () => {
  const de = "5561999993333@s.whatsapp.net";
  await k.chega(sock, msg("oi", { de }));
  const c = (await k.crm.listarContatos("loja", { busca: "61999993333" })).contatos[0];
  await k.crm.consentir("loja", c.id, { concedido: true, canal: "balcão", versao: "v1" });
  assert.equal((await k.crm.lerContato("loja", c.id)).aceita_marketing, true);
  const n = sock.enviados.length;
  await k.chega(sock, msg("Sair", { de })); await k.chega(sock, msg("sair", { de }));
  assert.equal(sock.enviados.length, n + 1);
  assert.equal((await k.crm.lerContato("loja", c.id)).aceita_marketing, false);
});
test("histórico: 30 conversas mais recentes, sem funil e sem robô", async () => {
  const h = await montar(); const s = await h.conectar();
  const base = Date.now() - 86_400_000;
  const messages = [];
  for (let i = 0; i < 40; i++) for (let j = 0; j < 2; j++) messages.push(msg(`h${i}-${j}`, { de: `55119${String(80000000 + i)}@s.whatsapp.net`, quando: base + i * 60_000 + j * 1000, minha: j === 1 }));
  s.ev.emit("messaging-history.set", { messages: messages.slice(0, 50), contacts: [], lidPnMappings: [] });
  s.ev.emit("messaging-history.set", { messages: messages.slice(50), contacts: [{ id: "5511980000039@s.whatsapp.net", name: "Nome da agenda" }] });
  await h.whatsapp._aguardarFila("loja");
  assert.equal(await h.atendimento.gravarHistorico("loja", "5511900000000"), 60);
  const l = await h.atendimento.listarConversas("loja");
  assert.equal(l.length, 30);
  assert.equal(l[0].nome, "Nome da agenda"); assert.equal(l[0].etapa, null); assert.equal(l[0].nao_lidas, 0); assert.equal(l[0].modo, "humano");
  await h.whatsapp.encerrar();
});
test("LGPD: exportar traz tudo; anonimizar apaga conversa, notas e arquivos", async () => {
  const c = (await k.crm.listarContatos("loja", { busca: "11987654321" })).contatos[0];
  await k.crm.anotar("loja", c.id, "prefere manhã", { nome: "Bia" });
  await k.atendimento.enviarArquivo("loja", c.conversa_id, { dados: PNG, mime: "image/png" });
  const e = await k.crm.exportarContato("loja", c.id);
  assert.equal(e.notas[0].texto, "prefere manhã"); assert.ok(e.mensagens.length > 3);
  await k.crm.anonimizarContato("loja", c.id);
  await k.atendimento.limparMidias();
  assert.equal(k.midias.m.size, 0);
  await assert.rejects(k.crm.lerContato("loja", c.id), (x) => x.status === 404);
  const linha = await k.banco.um("select * from crm.contatos where id = $1", [c.id]);
  assert.ok(!JSON.stringify(linha).includes("987654321") && !JSON.stringify(linha).includes("Ana"));
  await k.chega(sock, msg("oi de novo")); // quem volta a escrever é um contato novo
  assert.equal((await k.crm.listarContatos("loja", { busca: "11987654321" })).total, 1);
});
test("mesmo telefone com outro externo_id é recusado; contato vindo do WhatsApp recebe o externo_id", async () => {
  const telefone = "4733334444";
  const { contato } = await k.crm.salvarContato("outra", { nome: "Mãe", telefone, externo_id: "42" });
  await assert.rejects(k.crm.salvarContato("outra", { nome: "Filho", telefone, externo_id: "43" }), (e) => e.status === 409 && e.extra.externo_id === "42" && e.extra.contato_id === contato.id);
  const igual = await k.crm.lerContato("outra", contato.id);
  assert.deepEqual([igual.nome, igual.externo_id], ["Mãe", "42"]);
  await k.atendimento.receber("outra", msg("oi", { de: "5548999995555@s.whatsapp.net", nome: "Zé" }), async () => null);
  const r = await k.crm.salvarContato("outra", { nome: "José", telefone: "48999995555", externo_id: "50" });
  assert.deepEqual([r.criado, r.contato.externo_id, Boolean(r.contato.conversa_id)], [false, "50", true]);
  await k.crm.anonimizarContato("outra", contato.id); await k.crm.anonimizarContato("outra", r.contato.id);
});
test("desligar com calma: fecha a conexão, salva a sessão e para as rotinas", async () => {
  const d = await montar();
  await d.ligar();
  const s = await d.conectar();
  s.opcoes.auth.creds.me = { id: "55:9" };
  s.ev.emit("creds.update", {});
  await d.desligar();
  assert.ok(s.fechado && !s.saiu); // fecha, mas o aparelho continua pareado
  assert.equal((await d.banco.um("select count(*)::int as n from crm.sessao_whatsapp where chave = 'creds'")).n, 1);
  assert.equal(d.whatsapp.situacao("loja").status, "desconectado");
});
test("funil, tags, importação e resumo", async () => {
  await k.crm.salvarEtapas("outra", [{ slug: "novo", nome: "Chegou" }, { slug: "fechado", nome: "Fechado", cor: "#112233" }]);
  const r = await k.crm.importarCsv("outra", "nome;telefone\nJoão;11981112222\nRuim;1\n");
  assert.deepEqual([r.criados, r.mantidos, r.erros.length], [1, 0, 1]);
  assert.equal((await k.crm.importarCsv("outra", "nome;telefone\nOutro nome;1181112222\n")).mantidos, 1); // mesmo número sem o 9
  const { contatos } = await k.crm.listarContatos("outra", { busca: "João" });
  assert.equal(contatos[0].aceita_marketing, false);
  await k.crm.definirTags("outra", contatos[0].id, ["VIP", "VIP", "sul"]);
  await k.crm.mudarEtapa("outra", contatos[0].id, "fechado", "Bia");
  const f = await k.crm.funil("outra");
  assert.equal(f[1].contatos[0].tags.length, 2);
  await assert.rejects(k.crm.salvarEtapas("outra", [{ slug: "novo", nome: "Só" }]), (e) => e.status === 409);
  await assert.rejects(k.crm.mudarEtapa("outra", contatos[0].id, "nao_existe"), /não existe/);
  assert.equal((await k.crm.historicoEtapas("outra", contatos[0].id))[0].por, "Bia");
  assert.match(await k.crm.exportarCsv("outra"), /João;'\+5511981112222/);
  assert.equal((await k.crm.resumo("outra")).funil.find((x) => x.slug === "fechado").contatos, 1);
});
test("sessão: cifrada, volta depois de reiniciar, some ao desconectar", async () => {
  const chave = randomBytes(32).toString("base64");
  const a = await montar({ chave }); const s1 = await a.conectar();
  const { creds, keys } = s1.opcoes.auth;
  creds.account = { details: Buffer.from("x") }; creds.me = { id: "55:1" };
  s1.ev.emit("creds.update", {});
  await keys.set({ session: { "a.0": Buffer.from("sessao-secreta") }, "lid-mapping": Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`l${i}`, `p${i}`])), "message-secret": { x: Buffer.from("n") } });
  await a.whatsapp.encerrar();
  const linhas = await a.banco.q("select chave, valor_cifrado from crm.sessao_whatsapp where conta = 'loja'");
  assert.equal(linhas.filter((l) => l.chave.startsWith("lid-mapping:")).length, 450);
  assert.ok(!linhas.some((l) => l.chave.startsWith("message-secret")) && linhas.every((l) => l.valor_cifrado.startsWith("v1:")));

  const b = await montar({ chave, db: a.db });
  await b.whatsapp.reconectarTodas(); await b.whatsapp.reconectarTodas();
  assert.equal(b.sockets.length, 1);
  const s2 = b.sockets[0];
  assert.equal(s2.opcoes.auth.creds.me.id, "55:1");
  assert.deepEqual(Buffer.from((await s2.opcoes.auth.keys.get("session", ["a.0"]))["a.0"]), Buffer.from("sessao-secreta"));
  assert.equal((await s2.opcoes.auth.keys.get("lid-mapping", ["l449"])).l449, "p449");
  s2.ev.emit("connection.update", { connection: "open" });
  await ate(() => b.whatsapp.situacao("loja").status === "conectado");
  s2.ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 440 } } } });
  await ate(() => b.whatsapp.situacao("loja").status === "desconectado");
  assert.ok((await b.banco.um("select count(*)::int as n from crm.sessao_whatsapp")).n > 0); // 440 não apaga a sessão
  await b.whatsapp.desconectar("loja");
  assert.equal((await b.banco.um("select count(*)::int as n from crm.sessao_whatsapp")).n, 0);
});
test("QR code, código por telefone e reinício 515", async () => {
  const q = await montar();
  await q.whatsapp.conectar("loja");
  q.sockets[0].ev.emit("connection.update", { qr: "abc" });
  await ate(() => q.whatsapp.situacao("loja").qrcode?.startsWith("data:image/png"));
  q.sockets[0].ev.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 515 } } } });
  await ate(() => q.sockets.length === 2);
  await q.whatsapp.conectar("loja", "5511900000000");
  q.sockets[2].ev.emit("connection.update", { qr: "abc" });
  await ate(() => q.whatsapp.situacao("loja").paircode === "ABCD-1234");
  assert.ok(q.sockets[1].fechado);
  await q.whatsapp.encerrar();
});
