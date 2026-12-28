import { normalizarTelefone } from "./telefone.mjs";

export const MAX_LINHAS = 2000;

/** Aspas, quebra de linha dentro do campo, BOM. O separador (; ou ,) é detectado: o Excel em português usa ";". */
export function lerCsv(texto) {
  const t = texto.replace(/^\uFEFF/, "");
  const primeira = t.split(/\r?\n/, 1)[0] ?? "";
  const sep = (primeira.match(/;/g)?.length ?? 0) > (primeira.match(/,/g)?.length ?? 0) ? ";" : ",";
  const linhas = [];
  let [campo, linha, aspas] = ["", [], false];
  const fechar = () => {
    linha.push(campo);
    campo = "";
    if (linha.some((c) => c.trim())) linhas.push(linha);
    linha = [];
  };
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (aspas) {
      if (ch !== '"') campo += ch;
      else if (t[i + 1] === '"') { campo += '"'; i++; }
      else aspas = false;
    } else if (ch === '"' && !campo) aspas = true;
    else if (ch === sep) { linha.push(campo); campo = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && t[i + 1] === "\n") i++; fechar(); }
    else campo += ch;
  }
  fechar();
  return linhas;
}

/** Célula que começa com = + - @ viraria fórmula na planilha de quem abre: ganha um apóstrofo. */
export function gerarCsv(linhas) {
  const celula = (v) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `\uFEFF${linhas.map((l) => l.map(celula).join(";")).join("\r\n")}\r\n`;
}

const COLUNAS = { nome: "nome", name: "nome", telefone: "telefone", celular: "telefone", whatsapp: "telefone", fone: "telefone", phone: "telefone", email: "email", "e-mail": "email", origem: "origem", id: "externo_id", externo_id: "externo_id" };
const chave = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** Confere o arquivo inteiro sem tocar no banco. Linha ruim vira erro e não derruba as outras. */
export function prepararImportacao(texto) {
  const tabela = lerCsv(texto);
  if (tabela.length < 2) return { validas: [], erros: [], fatal: "O arquivo precisa ter o cabeçalho e ao menos uma linha." };
  if (tabela.length - 1 > MAX_LINHAS) return { validas: [], erros: [], fatal: `Máximo de ${MAX_LINHAS} linhas por vez.` };
  const colunas = tabela[0].map((h) => COLUNAS[chave(h)] ?? null);
  if (!colunas.includes("nome") || !colunas.includes("telefone")) return { validas: [], erros: [], fatal: "O cabeçalho precisa ter as colunas nome e telefone." };
  const [validas, erros, vistos] = [[], [], new Set()];
  tabela.slice(1).forEach((l, i) => {
    const v = (c) => (colunas.includes(c) ? (l[colunas.indexOf(c)] ?? "").trim() : "");
    const linha = i + 2;
    const telefone = normalizarTelefone(v("telefone").replace(/^'/, ""));
    if (v("nome").length < 2 || v("nome").length > 160) return erros.push({ linha, motivo: "Nome inválido (2 a 160 letras)." });
    if (!telefone) return erros.push({ linha, motivo: "Telefone inválido (use DDD + número)." });
    if (vistos.has(telefone)) return erros.push({ linha, motivo: "Telefone repetido no arquivo." });
    if (v("email") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v("email"))) return erros.push({ linha, motivo: "E-mail inválido." });
    vistos.add(telefone);
    validas.push({ nome: v("nome"), telefone, email: v("email").toLowerCase() || null, origem: v("origem").slice(0, 80) || "Importação", externo_id: v("externo_id").slice(0, 100) || null });
  });
  return { validas, erros };
}
