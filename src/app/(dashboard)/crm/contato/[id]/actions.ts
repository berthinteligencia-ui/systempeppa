"use server"

import { revalidatePath } from "next/cache"
import { acessoCrm, crm, ErroCrm, UUID } from "@/lib/crm"

export async function anotar(id: string, texto: string): Promise<{ erro?: string }> {
    const r = await acessoCrm()
    if (r.status !== 200) return { erro: "Sem permissão." }
    const t = typeof texto === "string" ? texto.trim() : ""
    if (!UUID.test(id) || !t) return { erro: "Escreva a nota." }
    try {
        await crm(r.acesso.conta, "POST", `/contatos/${id}/notas`, { texto: t, usuario: { ref: r.acesso.usuarioId, nome: r.acesso.usuarioNome } })
    } catch (e) {
        return { erro: e instanceof ErroCrm ? e.message : "Não foi possível salvar." }
    }
    revalidatePath(`/crm/contato/${id}`)
    return {}
}
