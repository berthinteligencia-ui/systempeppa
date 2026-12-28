import { jidNormalizedUser, normalizeMessageContent } from "baileys";

const LIMITE_TEXTO = 8000;
const PESSOA = /^\d+@(s\.whatsapp\.net|lid)$/;
const digitos = (jid) => (jid ? (/^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/.exec(jid)?.[1] ?? null) : null);

/** Texto legível. Mídia vira um marcador ("[áudio]") com a legenda ou o nome do arquivo. */
export function textoDoConteudo(m) {
  const c = normalizeMessageContent(m);
  if (!c) return null;
  const texto = c.conversation || c.extendedTextMessage?.text || c.buttonsResponseMessage?.selectedDisplayText || c.templateButtonReplyMessage?.selectedDisplayText || c.listResponseMessage?.title;
  if (texto?.trim()) return { tipo: "texto", texto: texto.trim() };
  const midia = (rotulo, legenda) => ({ tipo: "midia", texto: [`[${rotulo}]`, legenda?.trim()].filter(Boolean).join(" ") });
  if (c.audioMessage) return midia("áudio");
  if (c.imageMessage) return midia("imagem", c.imageMessage.caption);
  if (c.videoMessage) return midia("vídeo", c.videoMessage.caption);
  if (c.documentMessage) return midia("documento", c.documentMessage.caption || c.documentMessage.fileName);
  if (c.stickerMessage) return midia("figurinha");
  if (c.locationMessage || c.liveLocationMessage) return midia("localização");
  if (c.contactMessage || c.contactsArrayMessage) return midia("contato");
  return null; // reações, edições e mensagens de controle
}

const MIME_ACEITO = /^(image\/(jpeg|png|webp|gif)|audio\/[a-z0-9.+-]+|application\/pdf)$/;

/** O necessário para baixar o arquivo depois. Foto de "visualização única" não é guardada. */
function extrairMidia(m) {
  const b = m.message?.ephemeralMessage?.message ?? m.message;
  if (b?.viewOnceMessage || b?.viewOnceMessageV2 || b?.viewOnceMessageV2Extension) return null;
  const c = normalizeMessageContent(m.message);
  const tipo = c?.imageMessage ? "imageMessage" : c?.audioMessage ? "audioMessage" : c?.documentMessage ? "documentMessage" : null;
  const a = tipo && c[tipo];
  const mime = a?.mimetype?.split(";")[0].trim().toLowerCase() ?? "";
  // o endereço vem de quem mandou a mensagem: só vale um caminho dentro do servidor de mídia do WhatsApp
  if (!a?.mediaKey || !a.directPath?.startsWith("/") || !MIME_ACEITO.test(mime) || a.viewOnce) return null;
  const { id, remoteJid, fromMe } = m.key;
  const tamanho = Number(a.fileLength ?? 0);
  return {
    mime,
    tamanho: tamanho > 0 ? tamanho : null,
    ref: { key: { id, remoteJid, fromMe }, message: { [tipo]: { url: "", directPath: a.directPath, mediaKey: a.mediaKey, mimetype: a.mimetype, fileSha256: a.fileSha256, fileEncSha256: a.fileEncSha256 } } },
  };
}

/**
 * Lê uma mensagem do WhatsApp; null para grupos, canais, status e o que não tem conteúdo.
 * telefoneDoLid: o WhatsApp pode esconder o número atrás de um endereço "@lid".
 */
export async function extrairMensagem(m, telefoneDoLid) {
  const { id, remoteJid, remoteJidAlt, fromMe } = m.key;
  if (!id || !remoteJid) return null;
  const jid = jidNormalizedUser(remoteJid);
  if (!PESSOA.test(jid)) return null;
  const c = textoDoConteudo(m.message);
  if (!c) return null;
  const telefone = digitos(remoteJid) ?? digitos(remoteJidAlt) ?? digitos(await Promise.resolve(telefoneDoLid(jid)).catch(() => null));
  const contexto = Object.values(normalizeMessageContent(m.message) ?? {}).find((x) => x?.contextInfo)?.contextInfo;
  const segundos = Number(m.messageTimestamp ?? 0);
  return {
    id, jid, telefone,
    doCelular: fromMe === true,
    nome: fromMe ? null : m.pushName?.trim() || null,
    tipo: c.tipo,
    texto: c.texto.slice(0, LIMITE_TEXTO),
    midia: c.tipo === "midia" ? extrairMidia(m) : null,
    quando: segundos > 0 ? new Date(segundos * 1000) : new Date(),
    citada: contexto?.stanzaId || null,
    encaminhada: contexto?.isForwarded === true,
  };
}
