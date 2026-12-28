import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { criarSistema } from "../src/index.mjs";

export const TOKEN = "t".repeat(40);
export const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
export async function ate(fn, ms = 5000) {
  for (const fim = Date.now() + ms; ;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > fim) throw new Error("não aconteceu a tempo");
    await dormir(10);
  }
}
/** Nada aqui fala com o WhatsApp de verdade. */
export function socketFalso(o) {
  let n = 0;
  const s = {
    opcoes: o, ev: new EventEmitter(), enviados: [], lidas: [], fechado: false, saiu: false, falhar: null, lids: {}, semWhatsapp: [], user: { id: "5511900000000:7@s.whatsapp.net", name: "Loja" },
    end: () => { s.fechado = true; }, logout: async () => { s.saiu = true; },
    onWhatsApp: async (fone) => [{ jid: `${fone}@s.whatsapp.net`, exists: !s.semWhatsapp.includes(fone) }],
    sendMessage: async (jid, conteudo, extra) => {
      if (s.falhar) throw s.falhar;
      s.enviados.push({ jid, conteudo, extra });
      return { key: { id: `S${++n}-${jid}` }, message: { conversation: conteudo.text ?? "" } };
    },
    readMessages: async (l) => { s.lidas.push(...l); }, sendPresenceUpdate: async () => {}, requestPairingCode: async () => "ABCD1234", updateMediaMessage: async (m) => m,
    signalRepository: { lidMapping: { getPNForLID: async (lid) => s.lids[lid] ?? null } },
  };
  return s;
}
export function memoria() {
  const m = new Map();
  return { m, salvar: async (c, d) => void m.set(c, Buffer.from(d)), ler: async (c) => m.get(c), apagar: async (c) => void m.delete(c) };
}
export async function montar(opcoes = {}) {
  const sockets = [];
  const midias = memoria();
  const db = opcoes.db ?? new PGlite();
  const sistema = await criarSistema({ cliente: db, chave: opcoes.chave ?? randomBytes(32).toString("base64"), midias, pausaCampanha: async () => {}, whatsapp: { versao: [2, 3000, 1], abrirSocket: (o) => { const s = socketFalso(o); sockets.push(s); return s; } }, ...opcoes.sistema });
  await sistema.crm.salvarConta("loja", { nome: "Loja" });
  await sistema.crm.salvarConta("outra", { nome: "Outra" });
  return {
    ...sistema, db, sockets, midias,
    async conectar(conta = "loja") {
      await sistema.whatsapp.conectar(conta);
      const s = sockets.at(-1);
      s.ev.emit("connection.update", { connection: "open" });
      await ate(async () => (await sistema.crm.lerConta(conta)).whatsapp_status === "conectado");
      return s;
    },
    async chega(sock, m, conta = "loja") { sock.ev.emit("messages.upsert", { messages: [m] }); await sistema.whatsapp._aguardarFila(conta); },
  };
}
let seq = 0;
export const msg = (texto, { de = "5511987654321@s.whatsapp.net", id = `M${++seq}`, minha = false, nome = "Ana", quando = Date.now(), ...resto } = {}) => ({ key: { id, remoteJid: de, fromMe: minha }, pushName: nome, messageTimestamp: Math.floor(quando / 1000), message: typeof texto === "string" ? { conversation: texto } : texto, ...resto });
export const PNG = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(40)]);
