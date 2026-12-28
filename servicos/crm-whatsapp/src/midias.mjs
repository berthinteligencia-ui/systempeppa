import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

/** Arquivos cifrados em uma pasta. Para S3 ou Supabase Storage, troque por um objeto com salvar, ler e apagar. */
export function midiasEmPasta(pasta, cripto) {
  const raiz = resolve(pasta);
  const local = (caminho) => {
    const p = resolve(raiz, caminho);
    if (!p.startsWith(raiz + sep)) throw new Error("Caminho de arquivo inválido.");
    return p;
  };
  return {
    async salvar(caminho, dados) {
      const p = local(caminho);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(`${p}.tmp`, cripto.cifrarBytes(dados)); // nunca deixa um arquivo pela metade no lugar do certo
      await rename(`${p}.tmp`, p);
    },
    ler: async (caminho) => cripto.decifrarBytes(await readFile(local(caminho))),
    apagar: (caminho) => rm(local(caminho), { force: true }),
  };
}

export const MAX_ENVIO = 16 * 1024 * 1024; // limite do WhatsApp para imagem e áudio
export const MAX_RECEBIDO = 25 * 1024 * 1024;

/** Reconhece pelo conteúdo, não pelo nome: arquivo renomeado não passa. */
export function reconhecerArquivo(b, mimeInformado = "") {
  const a = (de, ate) => b.subarray(de, ate).toString("latin1");
  const r = (classe, mime, voz = false) => ({ classe, mime, voz });
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return r("imagem", "image/jpeg");
  if (a(0, 8) === "\x89PNG\r\n\x1a\n") return r("imagem", "image/png");
  if (a(0, 5) === "%PDF-") return r("documento", "application/pdf");
  if (a(0, 4) === "OggS") return a(0, 200).includes("OpusHead") ? r("áudio", "audio/ogg", true) : null; // o WhatsApp só toca Ogg com Opus
  if (a(4, 8) === "ftyp") return a(8, 11) === "M4A" || mimeInformado.startsWith("audio/") ? r("áudio", "audio/mp4") : null; // o mesmo formato serve para vídeo
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return r("áudio", "audio/aac");
  if (a(0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return r("áudio", "audio/mpeg");
  return null;
}
export const nomePdf = (nome) => `${(String(nome ?? "").split(/[\\/]/).pop() ?? "").replace(/\p{C}/gu, "").replace(/\.pdf$/i, "").trim().slice(0, 100) || "documento"}.pdf`;
