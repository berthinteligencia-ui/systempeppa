import { assinarAviso } from "./cripto.mjs";

const MAX_TENTATIVAS = 16; // com a espera abaixo (5 s dobrando até 2 h), insiste por cerca de um dia

/** Entrega os eventos ao sistema principal. Pelo menos uma vez: quem recebe deve ignorar um id repetido. */
export function criarAvisos({ banco, crm, atendimento, url, segredo, buscar = fetch }) {
  /** O conteúdo é lido agora, e não guardado na fila: o que foi apagado (LGPD) não sai. */
  async function montar(e) {
    const { mensagem_id, contato_id, ...resto } = e.dados;
    if (mensagem_id) {
      const m = await banco.um("select conversa_id, apagada_em, criada_em from crm.mensagens where id = $1", [mensagem_id]);
      if (!m || m.apagada_em) return null;
      const { conversa, mensagens } = await atendimento.listarMensagens(e.conta, m.conversa_id, { limite: 20 });
      const mensagem = mensagens.find((x) => x.id === mensagem_id);
      if (!mensagem) return null; // ficou para trás de outras 20: os avisos delas já trazem a conversa
      return { mensagem, conversa: { id: conversa.id, modo: conversa.modo, versao: conversa.versao }, contato: await crm.lerContato(e.conta, conversa.contato_id) };
    }
    if (contato_id) return { ...resto, contato: await crm.lerContato(e.conta, contato_id) };
    return resto;
  }
  return {
    async entregar() {
      const fila = await banco.q("select id, conta, tipo, dados, tentativas, criado_em from crm.eventos where entregue_em is null and desistiu_em is null and proxima_em <= now() order by id limit 20");
      for (const e of fila) {
        // null = não existe mais, nada a entregar; undefined = falhou, tenta depois sem travar os outros
        const dados = await montar(e).catch((x) => (x.status === 404 ? null : void console.error("[avisos]", x.message)));
        let ok = dados === null;
        if (dados) {
          const corpo = JSON.stringify({ id: String(e.id), tipo: e.tipo, conta: e.conta, quando: e.criado_em, dados });
          const t = Math.floor(Date.now() / 1000);
          ok = await buscar(url, { method: "POST", headers: { "content-type": "application/json", "x-crm-assinatura": `t=${t},v1=${assinarAviso(segredo, t, corpo)}` }, body: corpo, redirect: "error", signal: AbortSignal.timeout(10_000) }).then((r) => r.ok, () => false);
        }
        if (ok) await banco.q("update crm.eventos set entregue_em = now() where id = $1", [e.id]);
        else await banco.q("update crm.eventos set tentativas = tentativas + 1, proxima_em = now() + make_interval(secs => least(7200, 5 * power(2, tentativas)::int)), desistiu_em = case when tentativas + 1 >= $2 then now() end where id = $1", [e.id, MAX_TENTATIVAS]);
      }
      return fila.length;
    },
    limpar: () => banco.q("delete from crm.eventos where coalesce(entregue_em, desistiu_em) < now() - interval '7 days'"),
  };
}
