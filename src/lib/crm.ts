import "server-only"
import { auth } from "@/lib/auth"
import { getSupabaseAdmin } from "@/lib/supabase-admin"
import { DEFAULT_PERMISSIONS } from "@/lib/permissions-config"

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export class ErroCrm extends Error {
    constructor(message: string, readonly status: number) {
        super(message)
    }
}

export function crmConfigurado() {
    return Boolean(process.env.CRM_URL && process.env.CRM_API_TOKEN && process.env.CRM_PAINEL_URL)
}

/** Chama o serviço do CRM. A conta vem sempre do login (companyId), nunca do navegador. */
export async function crm<T = any>(conta: string, metodo: string, caminho: string, corpo?: unknown): Promise<T> {
    let r: Response
    try {
        r = await fetch(`${process.env.CRM_URL}/v1/contas/${encodeURIComponent(conta)}${caminho}`, {
            method: metodo,
            cache: "no-store",
            signal: AbortSignal.timeout(10_000),
            headers: { authorization: `Bearer ${process.env.CRM_API_TOKEN}`, "content-type": "application/json" },
            body: corpo === undefined ? undefined : JSON.stringify(corpo),
        })
    } catch {
        throw new ErroCrm("O serviço do CRM não respondeu.", 503)
    }
    const d = await r.json().catch(() => null)
    if (!r.ok) throw new ErroCrm(d?.erro ?? "Erro no CRM.", r.status)
    return d as T
}

export interface AcessoCrm {
    conta: string
    empresa: string
    usuarioId: string
    usuarioNome: string
    admin: boolean
    podeSincronizar: boolean
}

/** Confere login e permissão no servidor. Se a consulta falhar, nega: aqui há conversas de pessoas. */
export async function acessoCrm(): Promise<{ status: 200; acesso: AcessoCrm } | { status: 401 | 403 }> {
    const session = await auth()
    const u = session?.user
    if (!u?.id || !u.companyId) return { status: 401 }

    if (u.role !== "ADMIN") {
        const { data, error } = await getSupabaseAdmin()
            .from("role_permissions")
            .select("permissions")
            .eq("company_id", u.companyId)
            .eq("role", u.role)
            .maybeSingle()
        // PGRST205: a tabela de permissões não existe neste banco; vale a regra padrão, como no resto do sistema
        if (error && error.code !== "PGRST205") return { status: 403 }
        const permitido = data?.permissions?.whatsapp ?? DEFAULT_PERMISSIONS[u.role]?.whatsapp ?? false
        if (permitido !== true) return { status: 403 }
    }

    return {
        status: 200,
        acesso: {
            conta: u.companyId,
            empresa: (u as { companyName?: string }).companyName ?? "",
            usuarioId: u.id,
            usuarioNome: u.name || "Atendente",
            admin: u.role === "ADMIN",
            podeSincronizar: u.role === "ADMIN" || u.role === "RH",
        },
    }
}
