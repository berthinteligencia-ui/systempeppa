import { getSupabaseAdmin } from "@/lib/supabase-admin"
import { auth } from "@/lib/auth"
import { redirect } from "next/navigation"
import { ComprovanteClient } from "./client"

export default async function ComprovantePage() {
    const session = await auth()
    if (!session?.user?.companyId) redirect("/login")

    const { data: depts } = await getSupabaseAdmin()
        .from("Department")
        .select("id, name")
        .eq("companyId", session.user.companyId)
        .order("name")

    return <ComprovanteClient departments={depts ?? []} />
}
