import assert from "node:assert/strict";
import { test } from "node:test";
import { emSilencio, textoDaCampanha } from "../src/campanhas.mjs";
import { acaoParaQueda, esperaReconexao } from "../src/conexao.mjs";
import { criarCripto, assinarToken, lerToken } from "../src/cripto.mjs";
import { gerarCsv, lerCsv, prepararImportacao } from "../src/csv.mjs";
import { extrairMensagem } from "../src/extrair.mjs";
import { midiasEmPasta, nomePdf, reconhecerArquivo } from "../src/midias.mjs";
import { normalizarTelefone, variantesTelefone } from "../src/telefone.mjs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG, msg } from "./apoio.mjs";

const chave = Buffer.alloc(32, 7).toString("base64");

test("telefone: formatos aceitos e 9º dígito", () => {
  assert.equal(normalizarTelefone("(11) 98765-4321"), "+5511987654321");
  assert.equal(normalizarTelefone("5511987654321"), "+5511987654321");
  assert.equal(normalizarTelefone("+351 912 345 678"), "+351912345678");
  for (const ruim of ["", "123", "(01) 98765-4321", "11 88765-43210", null]) assert.equal(normalizarTelefone(ruim), null);
  assert.deepEqual(variantesTelefone("551187654321"), ["+5511987654321", "+551187654321"]);
  assert.deepEqual(variantesTelefone("+5511987654321"), ["+5511987654321", "+551187654321"]);
  assert.deepEqual(variantesTelefone("+551133334444"), ["+551133334444"]); // fixo não ganha 9
});
test("cifra: ida e volta, adulteração e chave errada", () => {
  const c = criarCripto(chave);
  const v = c.cifrar("olá ç 😀");
  assert.equal(c.decifrar(v), "olá ç 😀");
  assert.notEqual(v, c.cifrar("olá ç 😀"));
  const b = Buffer.from(v.slice(3), "base64"); b[b.length - 1] ^= 1;
  assert.throws(() => c.decifrar(`v1:${b.toString("base64")}`));
  assert.throws(() => criarCripto(Buffer.alloc(32, 8).toString("base64")).decifrar(v));
  assert.throws(() => criarCripto("curta"), /32 bytes/);
});
test("token do painel: vence e não aceita alteração", () => {
  const t = assinarToken("s", { conta: "a", exp: 1000 });
  assert.equal(lerToken("s", t, 999).conta, "a");
  assert.equal(lerToken("s", t, 1000), null);
  assert.equal(lerToken("outro", t, 1), null);
  const outro = Buffer.from(JSON.stringify({ conta: "b", exp: 1e15 })).toString("base64url");
  assert.equal(lerToken("s", `${outro}.${t.split(".")[1]}`), null);
});
test("quedas: o que cada código faz", () => {
  assert.equal(acaoParaQueda(515, true).acao, "reiniciar");
  assert.equal(acaoParaQueda(401, true).acao, "esquecer");
  assert.equal(acaoParaQueda(440, true).acao, "parar");
  assert.equal(acaoParaQueda(408, true).acao, "reconectar");
  assert.equal(acaoParaQueda(408, false).acao, "esquecer");
  assert.deepEqual([0, 1, 9].map(esperaReconexao), [2000, 4000, 60000]);
});
test("extração: grupos ficam de fora; visualização única não é guardada; LID vira telefone", async () => {
  const sem = async () => null;
  assert.equal(await extrairMensagem(msg("oi", { de: "123-456@g.us" }), sem), null);
  assert.equal(await extrairMensagem(msg("oi", { de: "status@broadcast" }), sem), null);
  assert.equal(await extrairMensagem(msg({ reactionMessage: { text: "x" } }), sem), null);
  const lid = await extrairMensagem(msg("oi", { de: "999@lid" }), async () => "5511987654321:3@s.whatsapp.net");
  assert.equal(lid.telefone, "5511987654321");
  const imagem = { imageMessage: { caption: "foto", mimetype: "image/jpeg", mediaKey: Buffer.alloc(32), directPath: "/v/x", fileLength: 10 } };
  const com = await extrairMensagem(msg(imagem), sem);
  assert.equal(com.texto, "[imagem] foto");
  assert.equal(com.midia.mime, "image/jpeg");
  assert.equal(com.midia.ref.message.imageMessage.url, "");
  assert.equal((await extrairMensagem(msg({ viewOnceMessage: { message: imagem } }), sem)).midia, null);
  assert.equal((await extrairMensagem(msg({ imageMessage: { ...imagem.imageMessage, directPath: "https://mau.example/x" } }), sem)).midia, null);
});
test("arquivos: reconhece pelo conteúdo", () => {
  assert.equal(reconhecerArquivo(PNG).mime, "image/png");
  assert.equal(reconhecerArquivo(Buffer.from("<html><script>alert(1)</script>")), null);
  assert.equal(reconhecerArquivo(Buffer.from("OggS vorbis qualquer coisa")), null);
  assert.equal(nomePdf("../../x\\contrato.PDF"), "contrato.pdf");
});
test("arquivos em pasta: cifrados e presos à pasta", async () => {
  const pasta = await mkdtemp(join(tmpdir(), "crm-"));
  try {
    const m = midiasEmPasta(pasta, criarCripto(chave));
    await m.salvar("loja/a", Buffer.from("segredo"));
    assert.equal((await m.ler("loja/a")).toString(), "segredo");
    assert.ok(!(await readFile(join(pasta, "loja", "a"))).includes("segredo"));
    await assert.rejects(async () => m.ler("../fora"));
    await m.apagar("loja/a"); await m.apagar("loja/a");
  } finally { await rm(pasta, { recursive: true }); }
});
test("planilha: separador, aspas, erros por linha e fórmula neutralizada", () => {
  assert.deepEqual(lerCsv('\uFEFFnome;telefone\r\n"Silva; ""Ana""";11\r\n'), [["nome", "telefone"], ['Silva; "Ana"', "11"]]);
  const r = prepararImportacao("Nome,Celular\nAna,11987654321\nBia,11987654321\nC,1\n");
  assert.equal(r.validas.length, 1);
  assert.deepEqual(r.erros.map((e) => e.linha), [3, 4]);
  assert.match(gerarCsv([["=1+1", "+55", "a;b"]]), /'=1\+1;'\+55;"a;b"/);
});
test("campanha: silêncio que passa da meia-noite e primeiro nome", () => {
  const as = (h) => new Date(`2026-01-10T${h}:30:00Z`); // São Paulo = UTC-3
  assert.equal(emSilencio("America/Sao_Paulo", 20, 8, as("23")), true); // 20h30
  assert.equal(emSilencio("America/Sao_Paulo", 20, 8, as("10")), true); // 7h30
  assert.equal(emSilencio("America/Sao_Paulo", 20, 8, as("11")), false); // 8h30
  assert.equal(emSilencio("America/Sao_Paulo", 0, 0, as("11")), false);
  assert.match(textoDaCampanha("Oi {nome}! $&", "Ana Maria"), /^Oi Ana! \$&\n\nResponda SAIR/);
});
