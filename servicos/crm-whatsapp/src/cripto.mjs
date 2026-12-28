import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** AES-256-GCM. Texto: "v1:" + base64(iv 12 | tag 16 | conteúdo). O prefixo permite trocar de chave no futuro. */
export function criarCripto(chaveBase64) {
  const chave = Buffer.from(chaveBase64 ?? "", "base64");
  if (chave.length !== 32) throw new Error("ENCRYPTION_KEY precisa ter 32 bytes em base64. Gere com: npm run chaves");
  const cifrarBytes = (dados) => {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", chave, iv);
    const corpo = Buffer.concat([c.update(dados), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), corpo]);
  };
  const decifrarBytes = (b) => {
    if (b.length < 28) throw new Error("Dado cifrado inválido.");
    const d = createDecipheriv("aes-256-gcm", chave, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]);
  };
  return {
    cifrarBytes,
    decifrarBytes,
    cifrar: (texto) => `v1:${cifrarBytes(Buffer.from(texto, "utf8")).toString("base64")}`,
    decifrar: (valor) => {
      if (!valor?.startsWith("v1:")) throw new Error("Formato de dado cifrado desconhecido.");
      return decifrarBytes(Buffer.from(valor.slice(3), "base64")).toString("utf8");
    },
  };
}

const hmac = (segredo, texto) => createHmac("sha256", segredo).update(texto).digest("base64url");
export const iguais = (a, b) => {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(String(b))];
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Token curto para o navegador de UMA pessoa, em UMA conta. */
export function assinarToken(segredo, dados) {
  const corpo = Buffer.from(JSON.stringify(dados)).toString("base64url");
  return `${corpo}.${hmac(segredo, `painel.${corpo}`)}`;
}
export function lerToken(segredo, token, agora = Date.now()) {
  const [corpo, assinatura, sobra] = String(token).split(".");
  if (!corpo || !assinatura || sobra !== undefined || !iguais(assinatura, hmac(segredo, `painel.${corpo}`))) return null;
  try {
    const d = JSON.parse(Buffer.from(corpo, "base64url").toString("utf8"));
    return typeof d.exp === "number" && d.exp > agora ? d : null;
  } catch {
    return null;
  }
}

/** Assinatura do webhook: HMAC-SHA256 em hexadecimal de "<t>.<corpo>". */
export const assinarAviso = (segredo, t, corpo) => createHmac("sha256", segredo).update(`${t}.${corpo}`).digest("hex");
