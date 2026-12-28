import { exigirId } from "./crm.mjs";
import { ErroDesconectado, recusar } from "./erros.mjs";

export const RODAPE = "Responda SAIR para não receber mais mensagens.";
export const textoDaCampanha = (mensagem, nome) => `${mensagem.replace(/\{\s*nome\s*\}/gi, () => nome.trim().split(/\s+/)[0] ?? "").trim()}\n\n${RODAPE}`;

/** Motivo para não receber; null = pode. É conferido ao iniciar E de novo na hora de cada envio. */
const MOTIVO = `case when c.anonimizado_em is not null then 'anonimizado' when c.opt_out then 'opt_out'
  when not coalesce((select k.concedido from crm.consentimentos k where k.contato_id = c.id and k.tipo = 'marketing' order by k.id desc limit 1), false) then 'sem_consentimento' end`;
const PUBLICO = `from crm.contatos c left join crm.etapas e on e.id = c.etapa_id where c.conta = $1 and c.anonimizado_em is null
  and (cardinality($2::text[]) = 0 or e.slug = any($2::text[]))
  and (cardinality($3::text[]) = 0 or exists (select 1 from crm.contato_tags ct join crm.tags t on t.id = ct.tag_id where ct.contato_id = c.id and t.nome = any($3::text[])))`;

export function emSilencio(fuso, inicio, fim, agora = new Date()) {
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: fuso, hour: "2-digit", hourCycle: "h23" }).format(agora));
  return inicio === fim ? false : inicio < fim ? h >= inicio && h < fim : h >= inicio || h < fim;
}

export function criarCampanhas({ banco, whatsapp, pausa = () => new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500)) }) {
  const segmentoDe = (s = {}) => {
    const lista = (v, campo) => (v === undefined ? [] : Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === "string") ? v : recusar(`segmento.${campo} precisa ser uma lista de textos.`));
    return { etapas: lista(s?.etapas, "etapas"), tags: lista(s?.tags, "tags") };
  };
  const ler = async (conta, id, t = banco) => (await t.um("select id, nome, mensagem, segmento, status, agendada_para, criada_em, concluida_em from crm.campanhas where id = $1 and conta = $2", [exigirId(id, "Campanha"), conta])) ?? recusar("Campanha não encontrada.", 404);

  return {
    async previa(conta, segmento) {
      const s = segmentoDe(segmento);
      return banco.um(`select count(*)::int as total, count(*) filter (where motivo is null)::int as podem_receber, count(*) filter (where motivo = 'opt_out')::int as sairam, count(*) filter (where motivo = 'sem_consentimento')::int as sem_consentimento from (select ${MOTIVO} as motivo ${PUBLICO}) x`, [conta, s.etapas, s.tags]);
    },
    async criar(conta, d) {
      const [nome, mensagem] = [String(d?.nome ?? "").trim(), String(d?.mensagem ?? "").trim()];
      if (!nome || nome.length > 120) recusar("Informe o nome da campanha (até 120 letras).");
      if (!mensagem || mensagem.length > 900) recusar("Escreva a mensagem (até 900 letras).");
      if (d.agendada_para && Number.isNaN(Date.parse(d.agendada_para))) recusar("agendada_para: data inválida.");
      const { id } = await banco.um("insert into crm.campanhas (conta, nome, mensagem, segmento, agendada_para) values ($1, $2, $3, $4, $5) returning id", [conta, nome, mensagem, JSON.stringify(segmentoDe(d.segmento)), d.agendada_para ?? null]);
      return ler(conta, id);
    },
    listar: (conta) => banco.q("select c.id, c.nome, c.status, c.agendada_para, c.criada_em, c.concluida_em, count(e.id)::int as total, count(e.id) filter (where e.status = 'enviado')::int as enviados, count(e.id) filter (where e.status = 'falhou')::int as falhas, count(e.id) filter (where e.status = 'ignorado')::int as ignorados from crm.campanhas c left join crm.campanha_envios e on e.campanha_id = c.id where c.conta = $1 group by c.id order by c.criada_em desc limit 100", [conta]),
    iniciar: (conta, id) => banco.tx(async (t) => {
      const c = await ler(conta, id, t);
      const ok = await t.um("update crm.campanhas set status = 'enviando' where id = $1 and status = 'rascunho' returning id", [c.id]);
      if (!ok) recusar("Só um rascunho pode ser iniciado.", 409);
      const n = await t.q(`insert into crm.campanha_envios (conta, campanha_id, contato_id) select $1, $4, x.id from (select c.id, ${MOTIVO} as motivo ${PUBLICO}) x where x.motivo is null returning id`, [conta, c.segmento.etapas, c.segmento.tags, c.id]);
      if (!n.length) recusar("Ninguém deste público aceitou receber mensagens de marketing.", 409);
      return { na_fila: n.length };
    }),
    cancelar: (conta, id) => banco.tx(async (t) => {
      const c = await ler(conta, id, t);
      if (!["rascunho", "enviando"].includes(c.status)) recusar("Esta campanha já terminou.", 409);
      await t.q("update crm.campanhas set status = 'cancelada', concluida_em = now() where id = $1", [c.id]);
      await t.q("update crm.campanha_envios set status = 'ignorado', erro = 'cancelada' where campanha_id = $1 and status = 'pendente'", [c.id]);
    }),

    /** Rotina: poucos envios por rodada, um de cada vez, com pausa irregular. Cada um sai NO MÁXIMO UMA VEZ. */
    async processar(limite = 10, agora = new Date()) {
      await banco.q("update crm.campanha_envios set status = 'falhou', erro = 'interrompido' where status = 'enviando' and reservado_em < now() - interval '10 minutes'");
      let enviados = 0;
      const contas = await banco.q(
        `select a.* from crm.contas a where a.whatsapp_status = 'conectado' and exists (select 1 from crm.campanha_envios e join crm.campanhas c on c.id = e.campanha_id
           where e.conta = a.id and e.status = 'pendente' and c.status = 'enviando' and (c.agendada_para is null or c.agendada_para <= now()))`);
      for (const a of contas) {
        if (emSilencio(a.fuso, a.silencio_inicio, a.silencio_fim, agora)) continue;
        for (let i = 0; i < limite; i++) {
          if (whatsapp.situacao(a.id).status !== "conectado") break; // sem conexão, cada envio viraria "falhou"
          const { n } = await banco.um("select count(*)::int as n from crm.campanha_envios where conta = $1 and (status = 'enviando' or enviado_em > now() - interval '24 hours')", [a.id]);
          if (n >= a.limite_campanha_diario) break;
          const e = await banco.tx(async (t) => {
            const x = await t.um(
              `select e.id, c.nome, coalesce(v.jid, c.telefone) as destino, k.mensagem, ${MOTIVO} as motivo from crm.campanha_envios e join crm.campanhas k on k.id = e.campanha_id join crm.contatos c on c.id = e.contato_id
                 left join crm.conversas v on v.contato_id = c.id where e.conta = $1 and e.status = 'pendente' and k.status = 'enviando' and (k.agendada_para is null or k.agendada_para <= now()) order by k.criada_em, e.id limit 1 for update of e skip locked`, [a.id]);
            if (x) await t.q("update crm.campanha_envios set status = $2, erro = $3, reservado_em = now() where id = $1", [x.id, x.motivo ? "ignorado" : "enviando", x.motivo]);
            return x;
          });
          if (!e) break;
          if (e.motivo) continue;
          if (enviados) await pausa();
          try {
            await whatsapp.enviarTexto(a.id, e.destino, textoDaCampanha(e.mensagem, e.nome));
            await banco.q("update crm.campanha_envios set status = 'enviado', enviado_em = now() where id = $1", [e.id]);
            enviados += 1;
          } catch (x) {
            if (x instanceof ErroDesconectado) { // recusado antes de sair: pode voltar para a fila
              await banco.q("update crm.campanha_envios set status = 'pendente', reservado_em = null where id = $1", [e.id]);
              break;
            }
            await banco.q("update crm.campanha_envios set status = 'falhou', erro = $2 where id = $1", [e.id, String(x?.message ?? "falha").slice(0, 300)]);
          }
        }
      }
      await banco.q("update crm.campanhas c set status = 'concluida', concluida_em = now() where status = 'enviando' and not exists (select 1 from crm.campanha_envios e where e.campanha_id = c.id and e.status in ('pendente','enviando'))");
      return enviados;
    },
  };
}
