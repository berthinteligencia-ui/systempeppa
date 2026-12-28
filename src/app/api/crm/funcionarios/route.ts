import { NextResponse } from "next/server"
import { acessoCrm, crm, crmConfigurado, ErroCrm } from "@/lib/crm"
import { etiquetasDoFuncionario, localDoSetor } from "@/lib/crm-etiquetas"
import { getSupabaseAdmin } from "@/lib/supabase-admin"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const LOTE = 20

/** Leva os funcionários com telefone para os contatos, um lote por chamada, com etiquetas de cidade, secretaria, cargo e situação. Nunca CPF ou salário. */
export async function POST(req: Request) {
    const r = await acessoCrm()
    if (r.status !== 200) return NextResponse.json({ erro: "Sem permissão." }, { status: r.status })
    if (!r.acesso.podeSincronizar) return NextResponse.json({ erro: "Somente administrador ou RH." }, { status: 403 })
    if (!crmConfigurado()) return NextResponse.json({ erro: "O CRM ainda não foi configurado." }, { status: 503 })

    const pedido = Number(new URL(req.url).searchParams.get("de"))
    const de = Number.isSafeInteger(pedido) && pedido > 0 ? pedido : 0
    const { conta } = r.acesso

    const supabase = getSupabaseAdmin()
    const { data, error } = await supabase
        .from("Employee")
        .select("id, name, phone, status, position, departmentId")
        .eq("companyId", conta)
        .not("phone", "is", null)
        .neq("phone", "")
        .order("id")
        .range(de, de + LOTE - 1)
    const { data: setores, error: erroSetores } = await supabase.from("Department").select("id, name, parentId").eq("companyId", conta)
    if (error || erroSetores) return NextResponse.json({ erro: "Não foi possível ler os funcionários." }, { status: 500 })

    let enviados = 0
    const recusados: { nome: string; motivo: string }[] = []
    for (const f of data) {
        try {
            const { contato } = await crm<{ contato: { id: string; tags: { nome: string }[] } }>(conta, "POST", "/contatos", { nome: f.name, telefone: f.phone, externo_id: f.id, origem: "Funcionário", etapa: null })
            await crm(conta, "PUT", `/contatos/${contato.id}/tags`, {
                tags: etiquetasDoFuncionario({ status: f.status, position: f.position, ...localDoSetor(f.departmentId, setores) }, contato.tags.map(t => t.nome)),
            })
            enviados++
        } catch (e) {
            // telefone inválido ou repetido: anota e segue; serviço fora do ar: para
            if (e instanceof ErroCrm && (e.status === 400 || e.status === 409)) recusados.push({ nome: f.name, motivo: e.message })
            else return NextResponse.json({ erro: "O serviço do CRM parou de responder. Tente de novo." }, { status: 503 })
        }
    }
    // quem não tem telefone não pode ser contato de WhatsApp: informa quantos são
    let semTelefone: number | undefined
    if (de === 0) {
        const { count } = await supabase
            .from("Employee")
            .select("id", { count: "exact", head: true })
            .eq("companyId", conta)
            .or("phone.is.null,phone.eq.")
        semTelefone = count ?? undefined
    }
    return NextResponse.json({ enviados, recusados, semTelefone, proximo: data.length === LOTE ? de + LOTE : null })
}
