// npm run painel -- <conta> "<seu nome>" : cria a conta se faltar e mostra um link de 8 horas para o painel.
import { existsSync } from "node:fs";
if (existsSync(".env")) process.loadEnvFile(".env");
const [conta, nome = "Administrador"] = process.argv.slice(2);
if (!conta) { console.error('Use: npm run painel -- <conta> "<seu nome>"'); process.exit(1); }
const base = `http://127.0.0.1:${process.env.PORT || 3333}`;
const pedir = async (metodo, caminho, corpo) => {
  const r = await fetch(`${base}/v1/contas/${encodeURIComponent(conta)}${caminho}`, { method: metodo, headers: { authorization: `Bearer ${process.env.API_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(corpo) });
  const d = await r.json();
  if (!r.ok) throw new Error(d.erro);
  return d;
};
try {
  await pedir("PUT", "", {});
  const { token } = await pedir("POST", "/tokens", { ref: "terminal", nome, papel: "admin", minutos: 480 });
  console.log(`${base}/painel#token=${token}\nEste link dá acesso às conversas por 8 horas: não compartilhe.`);
} catch (e) {
  console.error(e.message === "fetch failed" ? "O serviço não está ligado. Abra outro terminal e rode: npm start" : e.message);
  process.exitCode = 1;
}
