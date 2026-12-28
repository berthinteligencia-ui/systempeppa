import { redirect } from "next/navigation"
import { acessoCrm } from "@/lib/crm"
import { WhatsappClient } from "./client"

export const dynamic = "force-dynamic"

export default async function ConexaoWhatsappPage() {
    const r = await acessoCrm()
    if (r.status === 401) redirect("/login")
    if (r.status !== 200 || !r.acesso.admin) redirect("/dashboard")
    return <WhatsappClient />
}
