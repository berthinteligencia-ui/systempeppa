import { BufferJSON, initAuthCreds, proto } from "baileys";

/** Credenciais do aparelho no banco, cifradas: o serviço reconecta sozinho ao reiniciar, sem novo QR code. */
const CREDS = "creds";
const LID = "lid-mapping:";

/**
 * Correspondência entre número e endereço escondido (LID). Ao parear chegam milhares, uma por vez, e toda
 * mensagem recebida espera nessa mesma fila: com uma ida ao banco para cada, as mensagens levavam minutos
 * para aparecer. Por isso ficam em memória e vão para o banco em lotes.
 */
class Correspondencias {
  #memoria = new Map();
  #pendentes = new Map();
  #timer = null;
  #gravando = Promise.resolve();
  constructor(salvar, remover) { this.salvar = salvar; this.remover = remover; }

  carregar(chave, valor) { this.#memoria.set(chave, valor); }
  ler(chave) { return this.#memoria.get(chave); }
  definir(chave, valor) {
    if (valor) this.#memoria.set(chave, valor);
    else this.#memoria.delete(chave);
    this.#pendentes.set(chave, valor);
    this.#timer ??= setTimeout(() => void this.descarregar().catch(() => {}), 1000);
  }
  #parar() { clearTimeout(this.#timer); this.#timer = null; }
  /** Grava o que falta. Se falhar, os itens voltam para a próxima tentativa. */
  descarregar() {
    this.#parar();
    this.#gravando = this.#gravando.catch(() => {}).then(async () => {
      const lote = this.#pendentes;
      if (!lote.size) return;
      this.#pendentes = new Map();
      try {
        const itens = [...lote].map(([chave, valor]) => ({ chave, valor }));
        await this.salvar(itens.filter((i) => i.valor));
        await this.remover(itens.filter((i) => !i.valor).map((i) => i.chave));
      } catch (e) {
        this.#pendentes = new Map([...lote, ...this.#pendentes]);
        this.#timer ??= setTimeout(() => void this.descarregar().catch(() => {}), 10_000);
        throw e;
      }
    });
    return this.#gravando;
  }
  /** Ao sair do WhatsApp: nada mais é gravado. */
  async descartar() {
    this.#parar();
    this.#pendentes = new Map();
    await this.#gravando.catch(() => {});
    this.#parar();
    this.#pendentes = new Map();
  }
}

export async function carregarSessao(banco, cripto, conta) {
  const abrir = (v) => JSON.parse(cripto.decifrar(v), BufferJSON.reviver);
  const ler = async (chaves) => new Map((await banco.q("select chave, valor_cifrado from crm.sessao_whatsapp where conta = $1 and chave = any($2::text[])", [conta, chaves])).map((l) => [l.chave, abrir(l.valor_cifrado)]));
  const gravar = async (itens) => {
    for (let i = 0; i < itens.length; i += 200) {
      const lote = itens.slice(i, i + 200);
      await banco.q(
        "insert into crm.sessao_whatsapp (conta, chave, valor_cifrado) select $1, * from unnest($2::text[], $3::text[]) on conflict (conta, chave) do update set valor_cifrado = excluded.valor_cifrado",
        [conta, lote.map((x) => x.chave), lote.map((x) => cripto.cifrar(JSON.stringify(x.valor, BufferJSON.replacer)))],
      );
    }
  };
  const apagar = async (chaves) => { if (chaves.length) await banco.q("delete from crm.sessao_whatsapp where conta = $1 and chave = any($2::text[])", [conta, chaves]); };

  const correspondencias = new Correspondencias(gravar, apagar);
  for (const l of await banco.q("select chave, valor_cifrado from crm.sessao_whatsapp where conta = $1 and chave like $2", [conta, `${LID}%`])) correspondencias.carregar(l.chave, abrir(l.valor_cifrado));
  const creds = (await ler([CREDS])).get(CREDS) ?? initAuthCreds();

  const keys = {
    async get(tipo, ids) {
      const r = {};
      const lidos = tipo === "lid-mapping" ? null : await ler(ids.map((id) => `${tipo}:${id}`));
      for (const id of ids) {
        let v = lidos ? lidos.get(`${tipo}:${id}`) : correspondencias.ler(`${LID}${id}`);
        if (v === undefined || v === null) continue;
        if (tipo === "app-state-sync-key") v = proto.Message.AppStateSyncKeyData.fromObject(v);
        r[id] = v;
      }
      return r;
    },
    async set(dados) {
      const [salvar, remover] = [[], []];
      for (const [tipo, registros] of Object.entries(dados)) {
        if (tipo === "message-secret") continue; // um por mensagem, só útil para enquetes: não acumula
        for (const [id, valor] of Object.entries(registros ?? {})) {
          if (tipo === "lid-mapping") correspondencias.definir(`${LID}${id}`, valor);
          else if (valor) salvar.push({ chave: `${tipo}:${id}`, valor });
          else remover.push(`${tipo}:${id}`);
        }
      }
      await gravar(salvar);
      await apagar(remover);
    },
  };
  return { creds, keys, correspondencias, salvarCreds: () => gravar([{ chave: CREDS, valor: creds }]) };
}

export const apagarSessao = (banco, conta) => banco.q("delete from crm.sessao_whatsapp where conta = $1", [conta]);
