import { gerarCsv, prepararImportacao } from "./csv.mjs";
import { recusar } from "./erros.mjs";
import { normalizarTelefone, variantesTelefone } from "./telefone.mjs";

/** Funil de atendimento aos funcionários. Os slugs são usados por atendimento.mjs para andar sozinho: mude só os nomes. */
export const ETAPAS_PADRAO = [
  { slug: "novo", nome: "Novo pedido", cor: "#dc2626" },
  { slug: "em_conversa", nome: "Em atendimento", cor: "#2563eb" },
  { slug: "aguardando", nome: "Aguardando funcionário", cor: "#d97706" },
  { slug: "em_analise", nome: "Em análise (RH/Financeiro)", cor: "#7c3aed" },
  { slug: "resolvido", nome: "Resolvido", cor: "#16a34a" },
];
export const SEM_NOME = "Contato do WhatsApp";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const exigirId = (id, oQue = "Registro") => (UUID.test(id ?? "") ? id : recusar(`${oQue} não encontrado.`, 404));
const texto = (v, max, campo) => {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t.length > max ? recusar(`${campo}: no máximo ${max} letras.`) : t || null;
};
const escaparLike = (s) => s.replace(/[\\%_]/g, "\\$&");
const COLUNAS = `c.id, c.externo_id, c.nome, c.telefone, c.email, c.nascimento::text as nascimento, c.origem, c.dados, c.responsavel_ref, c.opt_out, c.criado_em, c.atualizado_em,
  e.slug as etapa, coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'nome', t.nome, 'cor', t.cor) order by t.nome) from crm.contato_tags ct join crm.tags t on t.id = ct.tag_id where ct.contato_id = c.id), '[]') as tags,
  coalesce((select k.concedido from crm.consentimentos k where k.contato_id = c.id and k.tipo = 'marketing' order by k.id desc limit 1), false) and not c.opt_out as aceita_marketing,
  (select v.id from crm.conversas v where v.contato_id = c.id) as conversa_id`;
const DE = "from crm.contatos c left join crm.etapas e on e.id = c.etapa_id";

/** avisos = true grava os eventos que o webhook entrega ao sistema principal. */
export function criarCrm({ banco, cripto, avisos = false }) {
  const avisar = async (t, conta, tipo, dados) => { if (avisos) await t.q("insert into crm.eventos (conta, tipo, dados) values ($1, $2, $3)", [conta, tipo, JSON.stringify(dados)]); };

  /** origens: só move se estiver em uma destas etapas (ou em nenhuma). Sem origens, move sempre. */
  async function moverEtapa(t, conta, contatoId, slug, { origens = null, por = null } = {}) {
    const c = await t.um(`select c.id, e.slug ${DE} where c.id = $1 and c.conta = $2 and c.anonimizado_em is null for update of c`, [exigirId(contatoId, "Contato"), conta]);
    if (!c) recusar("Contato não encontrado.", 404);
    if (c.slug === slug || (origens && c.slug && !origens.includes(c.slug))) return false;
    const e = await t.um("select id from crm.etapas where conta = $1 and slug = $2", [conta, slug]);
    if (!e) return origens ? false : recusar("Esta etapa não existe.");
    await t.q("update crm.contatos set etapa_id = $2, atualizado_em = now() where id = $1", [c.id, e.id]);
    await t.q("insert into crm.etapa_historico (conta, contato_id, de, para, por) values ($1, $2, $3, $4, $5)", [conta, c.id, c.slug, slug, por]);
    await avisar(t, conta, "contato.etapa", { contato_id: c.id, de: c.slug, para: slug });
    return true;
  }

  const lerContato = async (conta, id, t = banco) => (await t.um(`select ${COLUNAS} ${DE} where c.id = $1 and c.conta = $2 and c.anonimizado_em is null`, [exigirId(id, "Contato"), conta])) ?? recusar("Contato não encontrado.", 404);

  function camposDoContato(d) {
    const r = {};
    if ("nome" in d) r.nome = texto(d.nome, 160, "Nome") ?? recusar("Informe o nome.");
    if ("telefone" in d) r.telefone = normalizarTelefone(d.telefone) ?? recusar("Telefone inválido. Use DDD + número, ou + e o código do país.");
    if ("email" in d) {
      r.email = texto(d.email, 200, "E-mail")?.toLowerCase() ?? null;
      if (r.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email)) recusar("E-mail inválido.");
    }
    if ("nascimento" in d) {
      r.nascimento = d.nascimento || null;
      if (r.nascimento && (!/^\d{4}-\d{2}-\d{2}$/.test(r.nascimento) || new Date(`${r.nascimento}T00:00:00Z`).toJSON()?.slice(0, 10) !== r.nascimento)) recusar("Data de nascimento inválida (AAAA-MM-DD).");
    }
    if ("origem" in d) r.origem = texto(d.origem, 80, "Origem");
    if ("externo_id" in d) r.externo_id = texto(d.externo_id, 100, "externo_id");
    if ("responsavel_ref" in d) r.responsavel_ref = texto(d.responsavel_ref, 100, "responsavel_ref");
    if ("dados" in d) {
      if (!d.dados || typeof d.dados !== "object" || Array.isArray(d.dados) || JSON.stringify(d.dados).length > 20_000) recusar("dados precisa ser um objeto de até 20 mil letras.");
      r.dados = JSON.stringify(d.dados);
    }
    return r;
  }

  const crm = {
    avisar, moverEtapa, lerContato,

    // -------------------------------------------------------------- contas
    /** Cria a conta (com o funil padrão) ou atualiza as configurações dela. */
    async salvarConta(id, d = {}) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(id ?? "")) recusar("Conta inválida: use letras, números, - e _.");
      const v = {};
      if ("nome" in d) v.nome = texto(d.nome, 120, "Nome") ?? "";
      if ("fuso" in d) {
        try { new Intl.DateTimeFormat("pt-BR", { timeZone: d.fuso || recusar("Fuso horário inválido.") }); } catch { recusar("Fuso horário inválido."); }
        v.fuso = d.fuso;
      }
      if ("bot_ativo" in d) v.bot_ativo = d.bot_ativo === true;
      for (const [k, min, max] of [["silencio_inicio", 0, 23], ["silencio_fim", 0, 23], ["limite_campanha_diario", 1, 1000]]) {
        if (k in d) v[k] = Number.isInteger(d[k]) && d[k] >= min && d[k] <= max ? d[k] : recusar(`${k}: de ${min} a ${max}.`);
      }
      return banco.tx(async (t) => {
        const criada = await t.um("insert into crm.contas (id) values ($1) on conflict do nothing returning id", [id]);
        if (criada) for (const [i, e] of ETAPAS_PADRAO.entries()) await t.q("insert into crm.etapas (conta, slug, nome, cor, ordem) values ($1, $2, $3, $4, $5)", [id, e.slug, e.nome, e.cor, i]);
        const c = Object.keys(v);
        if (c.length) await t.q(`update crm.contas set ${c.map((k, i) => `${k} = $${i + 2}`).join(", ")} where id = $1`, [id, ...Object.values(v)]);
        return crm.lerConta(id, t);
      });
    },
    lerConta: async (id, t = banco) => (await t.um("select id, nome, fuso, bot_ativo, silencio_inicio, silencio_fim, limite_campanha_diario, whatsapp_status, whatsapp_numero from crm.contas where id = $1", [id])) ?? recusar("Conta não encontrada. Crie com PUT /v1/contas/<id>.", 404),

    // -------------------------------------------------------------- etapas e tags
    listarEtapas: (conta) => banco.q("select slug, nome, cor, ordem from crm.etapas where conta = $1 order by ordem", [conta]),
    /** Recebe o funil inteiro, na ordem. Etapa com gente dentro não pode sumir. */
    async salvarEtapas(conta, lista) {
      if (!Array.isArray(lista) || !lista.length || lista.length > 20) recusar("Informe de 1 a 20 etapas.");
      const etapas = lista.map((e) => ({ slug: String(e?.slug ?? ""), nome: texto(e?.nome, 60, "Nome da etapa"), cor: e?.cor ?? null }));
      if (etapas.some((e) => !/^[a-z0-9_]{1,40}$/.test(e.slug) || !e.nome || (e.cor && !/^#[0-9a-f]{6}$/i.test(e.cor))) || new Set(etapas.map((e) => e.slug)).size !== etapas.length) recusar("Cada etapa precisa de slug único (a-z, 0-9, _), nome e cor #rrggbb.");
      if (!etapas.some((e) => e.slug === "novo")) recusar('A etapa "novo" é obrigatória: é onde entra quem escreve pela primeira vez.');
      await banco.tx(async (t) => {
        const fora = await t.um("select e.nome from crm.etapas e where e.conta = $1 and not e.slug = any($2::text[]) and exists (select 1 from crm.contatos c where c.etapa_id = e.id)", [conta, etapas.map((e) => e.slug)]);
        if (fora) recusar(`Mova os contatos da etapa "${fora.nome}" antes de tirá-la.`, 409);
        await t.q("delete from crm.etapas where conta = $1 and not slug = any($2::text[])", [conta, etapas.map((e) => e.slug)]);
        for (const [i, e] of etapas.entries()) await t.q("insert into crm.etapas (conta, slug, nome, cor, ordem) values ($1, $2, $3, $4, $5) on conflict (conta, slug) do update set nome = excluded.nome, cor = excluded.cor, ordem = excluded.ordem", [conta, e.slug, e.nome, e.cor, i]);
      });
      return crm.listarEtapas(conta);
    },
    listarTags: (conta) => banco.q("select id, nome, cor from crm.tags where conta = $1 order by nome", [conta]),
    async definirTags(conta, contatoId, nomes) {
      if (!Array.isArray(nomes) || nomes.length > 30) recusar("Informe uma lista de até 30 tags.");
      const lista = [...new Set(nomes.map((n) => texto(n, 60, "Tag")).filter(Boolean))];
      return banco.tx(async (t) => {
        await lerContato(conta, contatoId, t);
        for (const n of lista) await t.q("insert into crm.tags (conta, nome) values ($1, $2) on conflict do nothing", [conta, n]);
        await t.q("delete from crm.contato_tags where contato_id = $1", [contatoId]);
        await t.q("insert into crm.contato_tags (conta, contato_id, tag_id) select $1, $2, id from crm.tags where conta = $1 and nome = any($3::text[])", [conta, contatoId, lista]);
        return lerContato(conta, contatoId, t);
      });
    },
    apagarTag: async (conta, id) => { await banco.q("delete from crm.tags where conta = $1 and id = $2", [conta, exigirId(id, "Tag")]); },

    // -------------------------------------------------------------- contatos
    async listarContatos(conta, { busca = "", etapa = "", tag = "", pagina = 1, porPagina = 50 } = {}) {
      const b = String(busca).trim().slice(0, 80);
      const digitos = b.replace(/\D/g, "");
      const p = Math.max(1, Math.trunc(Number(pagina)) || 1);
      const n = Math.min(200, Math.max(1, Math.trunc(Number(porPagina)) || 50));
      const linhas = await banco.q(
        `select ${COLUNAS}, count(*) over()::int as total ${DE} where c.conta = $1 and c.anonimizado_em is null
           and ($2 = '' or c.nome ilike $3 or c.email ilike $3 or ($4 <> '' and c.telefone like $5))
           and ($6 = '' or e.slug = $6)
           and ($7 = '' or exists (select 1 from crm.contato_tags ct join crm.tags t on t.id = ct.tag_id where ct.contato_id = c.id and t.nome = $7))
         order by c.atualizado_em desc, c.id limit $8 offset $9`,
        [conta, b, `%${escaparLike(b)}%`, digitos, `%${digitos}%`, String(etapa), String(tag), n, (p - 1) * n],
      );
      return { total: linhas[0]?.total ?? 0, pagina: p, contatos: linhas.map(({ total: _, ...c }) => c) };
    },
    /** Cria, ou atualiza quem já existe com o mesmo externo_id ou telefone (com e sem o 9º dígito). */
    async salvarContato(conta, d, { por = null } = {}) {
      const v = camposDoContato({ nome: undefined, telefone: undefined, ...d });
      return banco.tx(async (t) => {
        await t.q("select pg_advisory_xact_lock(hashtextextended('crm:' || $1, 0))", [conta]);
        const achado = await t.um(
          "select id, externo_id from crm.contatos where conta = $1 and anonimizado_em is null and (externo_id = $2 or telefone = any($3::text[])) order by (externo_id is not distinct from $2) desc limit 1",
          [conta, v.externo_id ?? null, variantesTelefone(v.telefone)],
        );
        // duas pessoas com o mesmo número (mãe e filho): juntar misturaria os cadastros e a conversa
        if (achado?.externo_id && v.externo_id && achado.externo_id !== v.externo_id) recusar("Este telefone já é de outro contato do seu sistema.", 409, { contato_id: achado.id, externo_id: achado.externo_id });
        if (achado) return { contato: await atualizar(t, conta, achado.id, v), criado: false };
        const c = Object.keys(v);
        const { id } = await t.um(`insert into crm.contatos (conta, ${c.join(", ")}) values ($1, ${c.map((_, i) => `$${i + 2}`).join(", ")}) returning id`, [conta, ...Object.values(v)]);
        if (d.etapa !== null) await moverEtapa(t, conta, id, d.etapa ?? "novo", { por }); // null: só cadastro, ainda sem pedido
        await avisar(t, conta, "contato.criado", { contato_id: id });
        return { contato: await lerContato(conta, id, t), criado: true };
      });
    },
    editarContato: (conta, id, d) => banco.tx((t) => atualizar(t, conta, exigirId(id, "Contato"), camposDoContato(d))),
    mudarEtapa: (conta, id, slug, por) => banco.tx(async (t) => { await moverEtapa(t, conta, id, String(slug ?? ""), { por }); return lerContato(conta, id, t); }),
    historicoEtapas: async (conta, id) => { await lerContato(conta, id); return banco.q("select de, para, por, em from crm.etapa_historico where contato_id = $1 order by em desc, id desc limit 100", [id]); },

    async funil(conta, porEtapa = 50) {
      const [etapas, totais, cartoes] = await Promise.all([
        crm.listarEtapas(conta),
        banco.q("select e.slug, count(*)::int as n from crm.contatos c join crm.etapas e on e.id = c.etapa_id where c.conta = $1 and c.anonimizado_em is null group by 1", [conta]),
        banco.q(`select * from (select ${COLUNAS}, row_number() over (partition by c.etapa_id order by c.atualizado_em desc) as pos ${DE} where c.conta = $1 and c.anonimizado_em is null and c.etapa_id is not null) x where pos <= $2`, [conta, porEtapa]),
      ]);
      return etapas.map((e) => ({ ...e, total: totais.find((x) => x.slug === e.slug)?.n ?? 0, contatos: cartoes.filter((c) => c.etapa === e.slug).map(({ pos: _, ...c }) => c) }));
    },
    async resumo(conta, dias = 30) {
      const n = Math.min(365, Math.max(1, Math.trunc(Number(dias)) || 30));
      const [origens, mensagens, funil] = await Promise.all([
        banco.q("select coalesce(origem, 'Não informada') as origem, count(*)::int as contatos from crm.contatos where conta = $1 and anonimizado_em is null and criado_em > now() - make_interval(days => $2::int) group by 1 order by 2 desc", [conta, n]),
        banco.um("select count(*) filter (where autor = 'contato')::int as recebidas, count(*) filter (where autor <> 'contato' and status = 'enviada')::int as enviadas, count(*) filter (where status = 'falhou')::int as falhas from crm.mensagens where conta = $1 and criada_em > now() - make_interval(days => $2::int)", [conta, n]),
        banco.q("select e.slug, e.nome, count(c.id)::int as contatos from crm.etapas e left join crm.contatos c on c.etapa_id = e.id and c.anonimizado_em is null where e.conta = $1 group by e.id order by e.ordem", [conta]),
      ]);
      return { dias: n, origens, mensagens, funil };
    },

    // -------------------------------------------------------------- notas, consentimento e LGPD
    async listarNotas(conta, id) {
      await lerContato(conta, id);
      return (await banco.q("select id, autor_nome, texto_cifrado, criada_em from crm.notas where contato_id = $1 order by criada_em desc limit 200", [id])).map(({ texto_cifrado, ...n }) => ({ ...n, texto: cripto.decifrar(texto_cifrado) }));
    },
    async anotar(conta, id, t, autor = {}) {
      const limpo = texto(t, 4000, "Nota") ?? recusar("Escreva a nota.");
      await lerContato(conta, id);
      return banco.um("insert into crm.notas (conta, contato_id, autor_ref, autor_nome, texto_cifrado) values ($1, $2, $3, $4, $5) returning id, autor_nome, criada_em", [conta, id, autor.ref ?? null, autor.nome ?? null, cripto.cifrar(limpo)]);
    },
    /** Registro de prova: nunca é alterado. Conceder marketing desfaz o "SAIR" anterior. */
    async consentir(conta, id, { tipo = "marketing", concedido, canal, versao }, por = null) {
      if (!["marketing", "tratamento_dados"].includes(tipo) || typeof concedido !== "boolean") recusar("Informe tipo (marketing ou tratamento_dados) e concedido (true ou false).");
      const [c, v] = [texto(canal, 40, "Canal") ?? recusar("Informe o canal em que a pessoa respondeu."), texto(versao, 80, "Versão") ?? recusar("Informe a versão do termo.")];
      return banco.tx(async (t) => {
        await lerContato(conta, id, t);
        await t.q("insert into crm.consentimentos (conta, contato_id, tipo, concedido, canal, versao, por) values ($1, $2, $3, $4, $5, $6, $7)", [conta, id, tipo, concedido, c, v, por]);
        if (tipo === "marketing") await t.q("update crm.contatos set opt_out = $2, opt_out_em = case when $2 then now() end where id = $1", [id, !concedido]);
        return lerContato(conta, id, t);
      });
    },
    /** "SAIR": para as campanhas na hora, inclusive as que já estavam na fila. */
    async sairDoMarketing(conta, contatoId) {
      return banco.tx(async (t) => {
        await t.q("update crm.campanha_envios set status = 'ignorado', erro = 'opt_out' where contato_id = $1 and conta = $2 and status = 'pendente'", [contatoId, conta]);
        const novo = await t.um("update crm.contatos set opt_out = true, opt_out_em = now() where id = $1 and conta = $2 and not opt_out returning id", [contatoId, conta]);
        if (!novo) return false;
        await t.q("insert into crm.consentimentos (conta, contato_id, tipo, concedido, canal, versao) values ($1, $2, 'marketing', false, 'whatsapp', 'resposta SAIR')", [conta, contatoId]);
        await avisar(t, conta, "contato.saiu", { contato_id: contatoId });
        return true;
      });
    },
    /** Pedido do titular (LGPD): tudo o que existe sobre a pessoa. */
    async exportarContato(conta, id) {
      const contato = await lerContato(conta, id);
      const [notas, etapas, consentimentos, mensagens] = await Promise.all([
        crm.listarNotas(conta, id), crm.historicoEtapas(conta, id),
        banco.q("select tipo, concedido, canal, versao, em from crm.consentimentos where contato_id = $1 order by id", [id]),
        banco.q("select m.autor, m.autor_nome, m.texto_cifrado, m.midia_mime, m.criada_em from crm.mensagens m join crm.conversas v on v.id = m.conversa_id where v.contato_id = $1 order by m.criada_em", [id]),
      ]);
      return { contato, notas, etapas, consentimentos, mensagens: mensagens.map(({ texto_cifrado, ...m }) => ({ ...m, texto: cripto.decifrar(texto_cifrado) })) };
    },
    /** Exclusão (LGPD): apaga conversa, arquivos, notas e tags; a linha fica sem dados, para os relatórios fecharem. */
    async anonimizarContato(conta, id) {
      await banco.tx(async (t) => {
        await lerContato(conta, id, t);
        for (const x of ["notas", "contato_tags", "conversas"]) await t.q(`delete from crm.${x} where contato_id = $1`, [id]);
        await t.q("update crm.campanha_envios set status = 'ignorado', erro = 'anonimizado' where contato_id = $1 and status = 'pendente'", [id]);
        await t.q(
          `update crm.contatos set nome = 'Contato anonimizado', telefone = '+999' || lpad(floor(random() * 1e9)::bigint::text, 9, '0'), email = null, nascimento = null, origem = null, externo_id = null,
             dados = '{}', responsavel_ref = null, etapa_id = null, opt_out = true, anonimizado_em = now() where id = $1`, [id]);
      });
    },

    // -------------------------------------------------------------- planilha
    async importarCsv(conta, conteudo) {
      const { validas, erros, fatal } = prepararImportacao(conteudo);
      if (fatal) recusar(fatal);
      const r = { criados: 0, mantidos: 0, erros };
      for (const v of validas) {
        // quem já existe não é alterado por planilha
        const existe = await banco.um("select 1 from crm.contatos where conta = $1 and anonimizado_em is null and (telefone = any($2::text[]) or externo_id = $3)", [conta, variantesTelefone(v.telefone), v.externo_id]);
        if (existe) r.mantidos += 1;
        else { await crm.salvarContato(conta, v); r.criados += 1; }
      }
      return r; // importar NÃO cria consentimento de marketing
    },
    async exportarCsv(conta) {
      const linhas = await banco.q(`select ${COLUNAS} ${DE} where c.conta = $1 and c.anonimizado_em is null order by c.nome`, [conta]);
      return gerarCsv([["nome", "telefone", "email", "origem", "etapa", "tags", "aceita marketing", "externo_id"], ...linhas.map((c) => [c.nome, c.telefone, c.email, c.origem, c.etapa, c.tags.map((t) => t.nome).join(", "), c.aceita_marketing ? "sim" : "não", c.externo_id])]);
    },
  };

  async function atualizar(t, conta, id, v) {
    const c = Object.keys(v);
    if (c.length) {
      try {
        const ok = await t.um(`update crm.contatos set ${c.map((k, i) => `${k} = $${i + 3}`).join(", ")}, atualizado_em = now() where id = $1 and conta = $2 and anonimizado_em is null returning id`, [id, conta, ...Object.values(v)]);
        if (!ok) recusar("Contato não encontrado.", 404);
      } catch (e) {
        if (e.code === "23505") recusar("Já existe um contato com este telefone ou externo_id.", 409);
        throw e;
      }
    }
    return lerContato(conta, id, t);
  }
  return crm;
}
