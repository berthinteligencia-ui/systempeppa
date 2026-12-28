"use client"

import { Bell, Calendar } from "lucide-react"
import { useSession } from "next-auth/react"
import { WhatsappStatus } from "./WhatsappStatus"

interface HeaderProps {
  title?: string
}

export function Header({ title = "Dashboard Executivo" }: HeaderProps) {
  const { data: session, status } = useSession()

  // Try to get company name from session, fallback to "FolhaPro" if everything fails
  const companyName = session?.user?.companyName || (status === "loading" ? "..." : title)
  const companyCnpj = session?.user?.companyCnpj || ""

  // Debug: If we have a user name but no company info, might be a stale session
  const userName = session?.user?.name

  const formatCnpj = (cnpj: string) => {
    const cleaned = cnpj.replace(/\D/g, "")
    if (cleaned.length !== 14) return cnpj
    return cleaned.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5")
  }

  return (
    <header className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-6">
      <div className="flex min-w-0 items-baseline gap-3">
        <h1 className="truncate text-sm font-semibold tracking-tight text-slate-900">
          {companyName}
        </h1>
        {companyCnpj ? (
          <p className="shrink-0 text-xs tabular-nums text-slate-500">
            CNPJ: {formatCnpj(companyCnpj)}
          </p>
        ) : session?.user ? (
          <p className="shrink-0 text-xs text-slate-500">
            Configurações da empresa pendentes
          </p>
        ) : null}
      </div>

      <div className="flex items-center gap-1">
        <WhatsappStatus />

        {/* Bell */}
        <button aria-label="Notificações" className="rounded-md p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900">
          <Bell className="h-4 w-4" />
        </button>

        {/* Calendar */}
        <button aria-label="Calendário" className="rounded-md p-2 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900">
          <Calendar className="h-4 w-4" />
        </button>
      </div>
    </header>
  )
}
