import { NextResponse } from "next/server"
import { acessoCrm, crm, crmConfigurado, ErroCrm } from "@/lib/crm"

export const dynamic = "force-dynamic"

const responder = (corpo: unknown, status = 200) => NextResponse.json(corpo, { status, headers: { "Cache-Control": "no-store" } })

/** Só administrador: quem lê o QR code controla o número da empresa. */
async function contaDoAdmin() {
    const r = await acessoCrm()
    if (r.status !== 200) return { recusa: responder({ erro: r.status === 401 ? "Entre no sistema de novo." : "Sem permissão." }, r.status) }
    if (!r.acesso.admin) return { recusa: responder({ erro: "Somente o administrador pode conectar o WhatsApp." }, 403) }
    if (!crmConfigurado()) return { recusa: responder({ erro: "O CRM ainda não foi configurado." }, 503) }
    return { acesso: r.acesso }
}

function falha(e: unknown) {
    if (e instanceof ErroCrm && e.status === 400) return responder({ erro: e.message }, 400)
    console.error("[crm whatsapp]", e instanceof ErroCrm ? e.status : "erro")
    return responder({ erro: e instanceof ErroCrm && e.status === 502 ? e.message : "O serviço do WhatsApp está desligado." }, 503)
}

export async function GET() {
    const { acesso, recusa } = await contaDoAdmin()
    if (recusa) return recusa
    try {
        return responder(await crm(acesso.conta, "GET", "/whatsapp"))
    } catch (e) {
        if (e instanceof ErroCrm && e.status === 404) return responder({ status: "desconectado" }) // empresa que nunca abriu o CRM
        return falha(e)
    }
}

export async function POST(req: Request) {
    const { acesso, recusa } = await contaDoAdmin()
    if (recusa) return recusa
    const { acao, telefone } = await req.json().catch(() => ({}))
    try {
        if (acao === "conectar") {
            await crm(acesso.conta, "PUT", "", acesso.empresa ? { nome: acesso.empresa.slice(0, 120) } : {})
            await crm(acesso.conta, "POST", "/whatsapp/conectar", typeof telefone === "string" && telefone.trim() ? { telefone } : {})
        } else if (acao === "desconectar") {
            await crm(acesso.conta, "POST", "/whatsapp/desconectar")
        } else {
            return responder({ erro: "Ação inválida." }, 400)
        }
        return responder({ ok: true })
    } catch (e) {
        return falha(e)
    }
}
