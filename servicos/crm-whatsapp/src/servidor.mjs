import { existsSync } from "node:fs";
import pg from "pg";
import { criarApi, criarSistema } from "./index.mjs";

if (existsSync(".env")) process.loadEnvFile(".env");
const { DATABASE_URL, API_TOKEN, ENCRYPTION_KEY, WEBHOOK_URL, WEBHOOK_SEGREDO, MIDIA_DIR, PAINEL_ORIGENS, HOST = "127.0.0.1", PORT = "3333" } = process.env;
const sair = (m) => { console.error(`[servico] ${m}`); process.exit(1); };
if (!DATABASE_URL) sair("Falta DATABASE_URL no .env.");
if ((API_TOKEN?.length ?? 0) < 32 || !ENCRYPTION_KEY) sair("Faltam API_TOKEN (32 caracteres ou mais) e ENCRYPTION_KEY no .env. Gere com: npm run chaves");
if (WEBHOOK_URL && (WEBHOOK_SEGREDO?.length ?? 0) < 32) sair("WEBHOOK_URL precisa de WEBHOOK_SEGREDO com 32 caracteres ou mais.");

const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 10, keepAlive: true });
pool.on("error", (e) => console.error("[banco]", e.message));

// Duas cópias ligadas ao mesmo banco derrubam uma à outra no WhatsApp (erro 440): só a que segura a trava trabalha.
const trava = await pool.connect().catch((e) => sair(`Banco de dados: ${e.message}`));
if (!(await trava.query("select pg_try_advisory_lock(hashtextextended('crm-whatsapp:servico', 0)) as ok")).rows[0].ok) sair("Já existe uma cópia deste serviço ligada a este banco.");
trava.on("error", () => sair("A conexão que segura a trava caiu. Reiniciando para não correr o risco de duas cópias.")); // o gerenciador liga de novo

try {
  const sistema = await criarSistema({ cliente: pool, chave: ENCRYPTION_KEY, pastaMidias: MIDIA_DIR || "./midias", webhook: WEBHOOK_URL ? { url: WEBHOOK_URL, segredo: WEBHOOK_SEGREDO } : null });
  const api = criarApi(sistema, { token: API_TOKEN, origens: PAINEL_ORIGENS });
  await new Promise((ok, erro) => api.once("error", erro).listen(Number(PORT), HOST, ok));
  await sistema.ligar();
  console.log(`[servico] ligado em http://${HOST}:${PORT} (painel em /painel)`);
  let saindo = false;
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, async () => {
    if (saindo) return;
    saindo = true;
    api.close();
    api.closeAllConnections();
    await sistema.desligar();
    process.exit(0);
  });
} catch (e) {
  sair(e instanceof Error ? e.message : "erro ao ligar");
}
