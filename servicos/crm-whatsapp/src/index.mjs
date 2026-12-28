import { criarAtendimento } from "./atendimento.mjs";
import { criarAvisos } from "./avisos.mjs";
import { criarBanco, prepararBanco } from "./banco.mjs";
import { criarCampanhas } from "./campanhas.mjs";
import { criarWhatsapp } from "./conexao.mjs";
import { criarCrm } from "./crm.mjs";
import { criarCripto } from "./cripto.mjs";
import { midiasEmPasta } from "./midias.mjs";

/**
 * Monta tudo. Use direto em um sistema Node, ou ligue src/servidor.mjs para falar por HTTP.
 *   cliente: Pool do "pg" · chave: ENCRYPTION_KEY · pastaMidias ou midias (salvar/ler/apagar)
 *   webhook: { url, segredo } · aoReceber: gancho para respostas automáticas no mesmo processo
 */
export async function criarSistema({ cliente, chave, pastaMidias = "./midias", midias, webhook = null, aoReceber = null, whatsapp: opcoes = {}, pausaCampanha }) {
  const banco = criarBanco(cliente);
  const cripto = criarCripto(chave);
  await prepararBanco(banco);
  const crm = criarCrm({ banco, cripto, avisos: Boolean(webhook) });
  let whatsapp;
  const ultima = new Map();
  const atendimento = criarAtendimento({ banco, cripto, crm, midias: midias ?? midiasEmPasta(pastaMidias, cripto), aoReceber, usarWhatsapp: () => whatsapp });
  whatsapp = criarWhatsapp({
    banco, cripto, ...opcoes,
    ganchos: { mensagem: atendimento.receber, historico: atendimento.historico, entrega: atendimento.entrega, mudanca: atendimento.mudanca, reacao: atendimento.reacao, sair: atendimento.sair, situacao: async (conta, status) => {
      if (ultima.get(conta) === status) return; // tentativas de reconexão repetem o mesmo estado
      ultima.set(conta, status);
      await crm.avisar(banco, conta, "whatsapp.situacao", { status });
    } },
  });
  const campanhas = criarCampanhas({ banco, whatsapp, ...(pausaCampanha ? { pausa: pausaCampanha } : {}) });
  const avisos = webhook ? criarAvisos({ banco, crm, atendimento, ...webhook }) : null;

  let timers = [];
  /** Cada rotina só agenda a próxima depois de terminar: rodadas nunca se sobrepõem. */
  function repetir(nome, ms, fn) {
    const r = { parado: false, rodando: null, timer: null };
    const ciclo = async () => {
      r.rodando = Promise.resolve().then(fn).catch((e) => console.error(`[${nome}]`, e instanceof Error ? e.message : "erro"));
      await r.rodando;
      if (!r.parado) r.timer = setTimeout(ciclo, ms);
    };
    r.timer = setTimeout(ciclo, 0);
    timers.push(r);
  }
  return {
    banco, cripto, crm, atendimento, whatsapp, campanhas, avisos,
    /** Chame uma vez, em UM processo só. */
    async ligar() {
      await atendimento.recuperar();
      await banco.q("update crm.contas set whatsapp_status = 'desconectado'");
      repetir("whatsapp", 60_000, whatsapp.reconectarTodas);
      repetir("campanhas", 30_000, () => campanhas.processar());
      repetir("arquivos", 60_000, atendimento.limparMidias);
      if (avisos) { repetir("avisos", 1000, avisos.entregar); repetir("avisos antigos", 3_600_000, avisos.limpar); }
    },
    async desligar() {
      for (const t of timers) { t.parado = true; clearTimeout(t.timer); }
      await whatsapp.encerrar();
      await Promise.race([Promise.all(timers.map((t) => t.rodando)), new Promise((r) => setTimeout(r, 8000).unref())]);
      timers = [];
    },
  };
}
export { ErroApi, ErroDesconectado, ErroNumero, ErroWhatsapp } from "./erros.mjs";
export { criarApi } from "./api.mjs";
