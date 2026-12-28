import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { ArrowLeft, MessageSquare } from "lucide-react"
import { Button } from "@/components/ui/button"
import { acessoCrm, crm, crmConfigurado, ErroCrm, UUID } from "@/lib/crm"
import { localDoSetor } from "@/lib/crm-etiquetas"
import { getSupabaseAdmin } from "@/lib/supabase-admin"
import { NovaNota } from "./nota"

export const dynamic = "force-dynamic"

type Contato = { id: string; externo_id: string | null; nome: string; telefone: string; email: string | null; origem: string | null; etapa: string | null; tags: { id: string; nome: string }[]; criado_em: string }
type Nota = { id: string; texto: string; autor_nome: string | null; criada_em: string }
type Passo = { de: string | null; para: string; por: string | null; em: string }
type Etapa = { slug: string; nome: string; cor: string | null }

const quando = (d: string) => new Date(d).toLocaleString("pt-BR", { timeZone: "America/Bahia", dateStyle: "short", timeStyle: "short" })
const dia = (d: string | null) => (d ? d.slice(0, 10).split("-").reverse().join("/") : null)
const reais = (v: unknown) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
const telefoneBr = (t: string) => t.replace(/^\+55(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3")

function Bloco({ titulo, children }: { titulo: string; children: React.ReactNode }) {
    return (
        <section className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="mb-3 text-sm font-semibold text-slate-900">{titulo}</h2>
            {children}
        </section>
    )
}
function Dados({ itens }: { itens: [string, string | null | undefined][] }) {
    return (
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
            {itens.map(([nome, valor]) => (
                <div key={nome} className="min-w-0">
                    <dt className="text-xs text-slate-500">{nome}</dt>
                    <dd className="break-words text-sm text-slate-900">{valor || "Não informado"}</dd>
                </div>
            ))}
        </dl>
    )
}

export default async function ContatoPage({ params }: { params: Promise<{ id: string }> }) {
    const r = await acessoCrm()
    if (r.status !== 200) redirect(r.status === 401 ? "/login" : "/dashboard")
    const { id } = await params
    if (!UUID.test(id)) notFound()
    if (!crmConfigurado()) redirect("/crm")
    const { conta, podeSincronizar } = r.acesso

    let dados: [Contato, Nota[], Passo[], Etapa[]]
    try {
        dados = await Promise.all([
            crm<Contato>(conta, "GET", `/contatos/${id}`),
            crm<Nota[]>(conta, "GET", `/contatos/${id}/notas`),
            crm<Passo[]>(conta, "GET", `/contatos/${id}/etapas`),
            crm<Etapa[]>(conta, "GET", "/etapas"),
        ])
    } catch (e) {
        if (e instanceof ErroCrm && e.status === 404) notFound()
        redirect("/crm") // lá aparece o aviso de serviço desligado
    }
    const [contato, notas, passos, etapas] = dados
    const nomeEtapa = (slug: string | null) => etapas.find(e => e.slug === slug)?.nome ?? slug ?? "Sem pedido aberto"

    // cadastro da folha: sempre filtrado pela empresa do login
    const supabase = getSupabaseAdmin()
    const [{ data: f }, { data: setores }, { data: recibos }] = contato.externo_id
        ? await Promise.all([
            supabase.from("Employee").select("cpf, position, status, pagamento, salary, hireDate, departmentId").eq("companyId", conta).eq("id", contato.externo_id).maybeSingle(),
            supabase.from("Department").select("id, name, parentId").eq("companyId", conta),
            podeSincronizar
                ? supabase.from("Comprovante").select("id, amount, extractedAt, situacao").eq("companyId", conta).eq("employeeId", contato.externo_id).order("extractedAt", { ascending: false }).limit(6)
                : Promise.resolve({ data: null }),
        ])
        : [{ data: null }, { data: null }, { data: null }]
    const local = localDoSetor(f?.departmentId, setores ?? [])

    return (
        <div className="mx-auto max-w-5xl space-y-4">
            <Link href="/crm" className="inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-900">
                <ArrowLeft className="h-4 w-4" /> Voltar ao CRM
            </Link>
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <h1 className="break-words text-lg font-semibold tracking-tight text-slate-900">{contato.nome}</h1>
                    <p className="text-sm text-slate-500">{telefoneBr(contato.telefone)} · {nomeEtapa(contato.etapa)}</p>
                </div>
                <Button asChild size="sm"><Link href={`/crm?contato=${id}`}><MessageSquare className="mr-2 h-4 w-4" /> Conversar</Link></Button>
            </div>
            {contato.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                    {contato.tags.map(t => <span key={t.id} className="rounded-md bg-blue-50 px-2 py-0.5 text-xs text-blue-700">{t.nome}</span>)}
                </div>
            )}

            <div className="grid items-start gap-4 lg:grid-cols-2">
                <div className="space-y-4">
                    <Bloco titulo="Cadastro">
                        {f ? (
                            <Dados itens={[
                                ["Cidade", local.cidade],
                                ["Secretaria", local.secretaria],
                                ["Cargo", f.position],
                                ["Situação", f.status === "ACTIVE" ? "Ativo" : "Inativo"],
                                ["Telefone", telefoneBr(contato.telefone)],
                                ["E-mail", contato.email],
                                ...(podeSincronizar ? [
                                    ["CPF", f.cpf],
                                    ["Admissão", dia(f.hireDate)],
                                    ["Salário", reais(f.salary)],
                                    ["Pagamento do mês", f.pagamento === "efetuado" ? "Efetuado" : "Pendente"],
                                ] as [string, string | null][] : []),
                            ]} />
                        ) : (
                            <>
                                <Dados itens={[["Telefone", telefoneBr(contato.telefone)], ["E-mail", contato.email], ["Origem", contato.origem]]} />
                                <p className="mt-4 text-sm text-slate-500">Este número não está ligado a um funcionário. Cadastre o telefone na página Funcionários e clique em &quot;Trazer funcionários&quot; no CRM.</p>
                            </>
                        )}
                    </Bloco>
                    {f && podeSincronizar && (
                        <Bloco titulo="Últimos comprovantes">
                            {recibos?.length ? (
                                <ul className="divide-y divide-slate-100 text-sm">
                                    {recibos.map(c => (
                                        <li key={c.id} className="flex justify-between gap-3 py-2">
                                            <span className="text-slate-500">{dia(c.extractedAt)}</span>
                                            <span className="text-slate-900">{c.amount ? reais(c.amount) : c.situacao}</span>
                                        </li>
                                    ))}
                                </ul>
                            ) : <p className="text-sm text-slate-500">Nenhum comprovante.</p>}
                        </Bloco>
                    )}
                </div>
                <div className="space-y-4">
                    <Bloco titulo="Notas">
                        <NovaNota id={id} />
                        <ul className="mt-4 space-y-3">
                            {notas.map(n => (
                                <li key={n.id} className="border-t border-slate-100 pt-3 text-sm">
                                    <p className="whitespace-pre-wrap break-words text-slate-900">{n.texto}</p>
                                    <p className="mt-1 text-xs text-slate-500">{[n.autor_nome, quando(n.criada_em)].filter(Boolean).join(" · ")}</p>
                                </li>
                            ))}
                        </ul>
                    </Bloco>
                    <Bloco titulo="Histórico do atendimento">
                        {passos.length ? (
                            <ul className="space-y-2 text-sm">
                                {passos.map((p, i) => (
                                    <li key={i} className="flex justify-between gap-3">
                                        <span className="text-slate-900">{nomeEtapa(p.para)}{p.por && <span className="text-slate-500"> · {p.por}</span>}</span>
                                        <span className="shrink-0 text-slate-500">{quando(p.em)}</span>
                                    </li>
                                ))}
                            </ul>
                        ) : <p className="text-sm text-slate-500">Nenhum pedido até agora.</p>}
                    </Bloco>
                </div>
            </div>
        </div>
    )
}
