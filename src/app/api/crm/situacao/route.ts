import { NextResponse } from "next/server"
import { acessoCrm, crm, crmConfigurado, ErroCrm } from "@/lib/crm"

export const dynamic = "force-dynamic"

/** Só diz se o WhatsApp da empresa está conectado, para o ícone do topo. Sem número nem QR code. */
export async function GET() {
    const responder = (corpo: object, status = 200) => NextResponse.json(corpo, { status, headers: { "Cache-Control": "no-store" } })
    const r = await acessoCrm()
    if (r.status !== 200) return responder({}, r.status)
    if (!crmConfigurado()) return responder({ status: "desligado", admin: r.acesso.admin })
    let status = "desligado"
    try {
        status = (await crm<{ status: string }>(r.acesso.conta, "GET", "/whatsapp")).status
    } catch (e) {
        if (e instanceof ErroCrm && e.status === 404) status = "desconectado" // empresa que nunca abriu o CRM
    }
    return responder({ status, admin: r.acesso.admin })
}
