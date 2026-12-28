import { redirect } from "next/navigation"
import { acessoCrm, UUID } from "@/lib/crm"
import { CrmClient } from "./client"

export const dynamic = "force-dynamic"

export default async function CrmPage({ searchParams }: { searchParams: Promise<{ contato?: string | string[] }> }) {
    const r = await acessoCrm()
    if (r.status !== 200) redirect(r.status === 401 ? "/login" : "/dashboard")
    const { contato } = await searchParams
    return <CrmClient podeSincronizar={r.acesso.podeSincronizar} contato={typeof contato === "string" && UUID.test(contato) ? contato : null} />
}
