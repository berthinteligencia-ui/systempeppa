"use client"

import { useRouter, useSearchParams } from "next/navigation"
import { ChevronDown } from "lucide-react"

const MESES = [
  "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
  "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
]

const CURRENT_YEAR = new Date().getFullYear()
const ANOS = Array.from({ length: 3 }, (_, i) => CURRENT_YEAR - i)

interface PeriodSelectorProps {
  month: number
  year: number
}

export function PeriodSelector({ month, year }: PeriodSelectorProps) {
  const router = useRouter()
  const searchParams = useSearchParams()

  function navigate(newMonth: number, newYear: number) {
    const params = new URLSearchParams(searchParams.toString())
    params.set("month", String(newMonth))
    params.set("year", String(newYear))
    router.push(`/dashboard?${params.toString()}`)
  }

  return (
    <div className="flex items-center gap-2">
      {/* Mês */}
      <div className="relative inline-flex items-center h-8 gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-[13px] text-slate-700 transition-colors hover:bg-slate-50 focus-within:ring-2 focus-within:ring-ring/40">
        <select
          value={month}
          onChange={e => navigate(Number(e.target.value), year)}
          className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
          aria-label="Selecionar mês"
        >
          {MESES.map((label, i) => (
            <option key={i + 1} value={i + 1}>{label}</option>
          ))}
        </select>
        {MESES[month - 1]}
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </div>

      {/* Ano */}
      <div className="relative inline-flex items-center h-8 gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-[13px] text-slate-700 transition-colors hover:bg-slate-50 focus-within:ring-2 focus-within:ring-ring/40">
        <select
          value={year}
          onChange={e => navigate(month, Number(e.target.value))}
          className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
          aria-label="Selecionar ano"
        >
          {ANOS.map(a => (
            <option key={a} value={a}>{a}</option>
          ))}
        </select>
        {year}
        <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </div>
    </div>
  )
}
