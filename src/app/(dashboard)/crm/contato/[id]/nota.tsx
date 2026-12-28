"use client"

import { useState, useTransition } from "react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { anotar } from "./actions"

export function NovaNota({ id }: { id: string }) {
    const [texto, setTexto] = useState("")
    const [erro, setErro] = useState<string | null>(null)
    const [salvando, iniciar] = useTransition()
    return (
        <form className="space-y-2" onSubmit={e => {
            e.preventDefault()
            iniciar(async () => {
                const r = await anotar(id, texto).catch(() => ({ erro: "Não foi possível salvar." }))
                setErro(r.erro ?? null)
                if (!r.erro) setTexto("")
            })
        }}>
            <Textarea value={texto} onChange={e => setTexto(e.target.value)} required maxLength={2000} rows={2} placeholder="Escreva uma nota sobre este atendimento" aria-label="Nova nota" />
            {erro && <p role="alert" className="text-sm text-red-600">{erro}</p>}
            <Button type="submit" size="sm" disabled={salvando}>{salvando ? "Salvando..." : "Salvar nota"}</Button>
        </form>
    )
}
