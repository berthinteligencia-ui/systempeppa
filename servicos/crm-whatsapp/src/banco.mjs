import { readFile } from "node:fs/promises";

/**
 * Tudo o que o kit pede do banco: q (linhas), um (primeira linha ou null) e tx (transação).
 * Aceita um Pool do "pg" ou um PGlite (testes). Para outro cliente de Postgres, escreva um objeto com estes três.
 */
export function criarBanco(cliente) {
  const embrulhar = (c) => {
    const q = async (sql, params = []) => (await c.query(sql, params)).rows;
    return { q, um: async (sql, params) => (await q(sql, params))[0] ?? null };
  };
  const base = embrulhar(cliente);
  if (typeof cliente.transaction === "function") {
    return { ...base, tx: (fn) => cliente.transaction((t) => fn(embrulhar(t))), exec: (sql) => cliente.exec(sql) };
  }
  return {
    ...base,
    exec: (sql) => cliente.query(sql),
    async tx(fn) {
      const c = await cliente.connect();
      let quebrou;
      try {
        await c.query("begin");
        const r = await fn(embrulhar(c));
        await c.query("commit");
        return r;
      } catch (e) {
        await c.query("rollback").catch((x) => { quebrou = x; });
        throw e;
      } finally {
        c.release(quebrou);
      }
    },
  };
}

/** Cria ou atualiza as tabelas. Pode rodar sempre que o serviço ligar. */
export async function prepararBanco(banco) {
  await banco.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
}
