import { NextResponse } from "next/server"
import { acessoCrm, crm, crmConfigurado, ErroCrm } from "@/lib/crm"

export const dynamic = "force-dynamic"

const semCache = { "Cache-Control": "no-store" }

/** Entrega ao navegador um link temporário do painel, só desta pessoa e desta empresa. */
export async function POST() {
    const r = await acessoCrm()
    if (r.status !== 200) {
        return NextResponse.json({ erro: r.status === 401 ? "Entre no sistema de novo." : "Você não tem permissão para usar o CRM." }, { status: r.status, headers: semCache })
    }
    if (!crmConfigurado()) return NextResponse.json({ erro: "O CRM ainda não foi configurado." }, { status: 503, headers: semCache })

    const { conta, empresa, usuarioId, usuarioNome, admin } = r.acesso
    try {
        await crm(conta, "PUT", "", empresa ? { nome: empresa.slice(0, 120) } : {})
        const { token } = await crm<{ token: string }>(conta, "POST", "/tokens", {
            ref: usuarioId,
            nome: usuarioNome,
            papel: admin ? "admin" : "atendente",
            minutos: 240,
        })
        return NextResponse.json({ url: `${process.env.CRM_PAINEL_URL}/painel#token=${token}` }, { headers: semCache })
    } catch (e) {
        console.error("[crm acesso]", e instanceof ErroCrm ? e.status : "erro")
        return NextResponse.json({ erro: "O serviço do CRM está desligado." }, { status: 503, headers: semCache })
    }
}
