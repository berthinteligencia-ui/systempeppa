"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { Check, X } from "lucide-react"
import { cn } from "@/lib/utils"

const TEXTO: Record<string, string> = {
  conectado: "WhatsApp conectado",
  conectando: "WhatsApp conectando",
  desconectado: "WhatsApp desconectado",
  desligado: "WhatsApp desconectado: o serviço está desligado",
}

export function WhatsappStatus() {
  const [situacao, setSituacao] = useState<{ status: string; admin: boolean } | null>(null)

  useEffect(() => {
    let vivo = true
    let timer: ReturnType<typeof setTimeout>
    const consultar = async () => {
      clearTimeout(timer)
      let proxima = 20_000
      if (!document.hidden) {
        try {
          const r = await fetch("/api/crm/situacao", { cache: "no-store" })
          if (r.status === 401 || r.status === 403) { if (vivo) setSituacao(null); return } // quem não usa o CRM não vê o ícone
          if (!r.ok) throw new Error()
          const d = await r.json()
          if (vivo) setSituacao(d)
          if (d.status === "conectando") proxima = 4_000
        } catch {
          if (vivo) setSituacao(s => ({ status: "desligado", admin: s?.admin ?? false }))
        }
      }
      if (vivo) { clearTimeout(timer); timer = setTimeout(consultar, proxima) }
    }
    const aoVoltar = () => { if (!document.hidden) void consultar() }
    void consultar()
    document.addEventListener("visibilitychange", aoVoltar)
    return () => { vivo = false; clearTimeout(timer); document.removeEventListener("visibilitychange", aoVoltar) }
  }, [])

  if (!situacao) return null
  const texto = TEXTO[situacao.status] ?? TEXTO.desconectado
  const conectado = situacao.status === "conectado"
  const conectando = situacao.status === "conectando"
  const Selo = conectado ? Check : X

  const icone = (
    <span className={cn("relative block", conectado ? "text-emerald-600" : conectando ? "text-amber-500" : "text-red-600")}>
      <svg viewBox="0 0 24 24" fill="currentColor" className={cn("h-5 w-5", conectando && "animate-pulse")} aria-hidden="true">
        <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z" />
      </svg>
      {!conectando && (
        <span className={cn("absolute -bottom-1 -right-1 flex h-3 w-3 items-center justify-center rounded-full text-white ring-2 ring-white", conectado ? "bg-emerald-600" : "bg-red-600")}>
          <Selo className="h-2 w-2" strokeWidth={4} aria-hidden="true" />
        </span>
      )}
    </span>
  )

  return situacao.admin ? (
    <Link href="/configuracoes/whatsapp" title={texto} aria-label={`${texto}. Abrir a conexão`} className="shrink-0 rounded-md p-1.5 transition-colors hover:bg-slate-100">{icone}</Link>
  ) : (
    <span role="img" title={texto} aria-label={texto} className="shrink-0 p-1.5">{icone}</span>
  )
}
