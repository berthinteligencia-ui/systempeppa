import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, CheckCircle2, ClipboardCheck,
  ClipboardList, CreditCard, Download, FileText, Landmark, TrendingUp, Users, Wallet,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import type { getDashboardData } from "@/lib/actions/dashboard"
import type { listNotasFiscais } from "@/lib/actions/nfs"
import { cn } from "@/lib/utils"
import { PeriodSelector } from "./period-selector"

export type DashboardData = NonNullable<Awaited<ReturnType<typeof getDashboardData>>>
export type DashboardNfs = Awaited<ReturnType<typeof listNotasFiscais>>

const ETAPAS = [FileText, Landmark, ClipboardList, CreditCard, CheckCircle2]

function fmtBRL(n: number) {
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
}

/** Quantidade de etapas concluídas no fluxo da nota fiscal. */
function etapasConcluidas(status: string) {
  if (status === "ANALISADA") return 3
  if (status === "APROVADA") return 2
  return 1
}

export function DashboardView({ data, nfs }: { data: DashboardData; nfs: DashboardNfs }) {
  const { kpis: metrics, alerts, period } = data
  const concluido = metrics.closingProgress === 100
  const subiu = metrics.variation >= 0
  const Trend = subiu ? ArrowUpRight : ArrowDownRight

  const kpis = [
    {
      title: "Custo total da empresa",
      value: fmtBRL(metrics.totalCost),
      icon: Wallet,
      detail: (
        <>
          <span className={cn("inline-flex items-center gap-0.5 align-bottom font-medium", subiu ? "text-emerald-600" : "text-red-600")}>
            <Trend className="h-3.5 w-3.5" />
            {metrics.variation > 0 && "+"}{metrics.variation.toFixed(1)}%
          </span>{" "}
          vs. mês anterior
        </>
      ),
    },
    {
      title: "Colaboradores",
      value: metrics.totalEmployees.toLocaleString("pt-BR"),
      icon: Users,
      detail: "Ativos no momento",
    },
    {
      title: "Pagamentos pendentes",
      value: metrics.pendingPaymentsCount.toLocaleString("pt-BR"),
      icon: ClipboardCheck,
      detail: "Colaboradores com pagamento em aberto",
    },
    {
      title: "Status financeiro",
      value: concluido ? "Concluído" : "Em andamento",
      icon: TrendingUp,
      detail: concluido ? "Tudo verificado" : "Aguardando unidades",
    },
  ]

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold tracking-tight text-slate-900">Visão geral</h2>
          <p className="text-sm text-slate-500">Consolidado de todas as unidades de negócio</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PeriodSelector month={period.month} year={period.year} />
          <Button size="sm">
            <Download /> Exportar
          </Button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {kpis.map((kpi) => (
          <div key={kpi.title} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-slate-500">
              <p className="text-[13px]">{kpi.title}</p>
              <kpi.icon className="h-4 w-4 text-slate-400" />
            </div>
            <p className="mt-2 text-2xl font-semibold tabular-nums tracking-tight text-slate-900">{kpi.value}</p>
            <p className="mt-1 text-xs text-slate-500">{kpi.detail}</p>
          </div>
        ))}
      </div>

      <div className="grid items-start gap-3 xl:grid-cols-3">
        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white xl:col-span-2">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <h3 className="text-sm font-semibold text-slate-900">Notas fiscais</h3>
            <a href="/nfs" className="text-[13px] font-medium text-blue-600 hover:underline">Ver todas</a>
          </div>
          {nfs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-slate-500">
              <FileText className="mb-2 h-6 w-6 text-slate-300" />
              <p className="text-sm">Nenhuma nota fiscal cadastrada</p>
            </div>
          ) : (
            <div className="max-h-[500px] overflow-auto">
              <table className="w-full text-sm">
                <thead className="sticky top-0 z-10 bg-slate-50">
                  <tr className="text-left text-xs text-slate-500">
                    <th className="w-64 px-4 py-2 font-medium">Unidade / Código</th>
                    <th className="px-4 py-2 font-medium">Fluxo de processamento</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {nfs.map((nf) => {
                    const concluidas = etapasConcluidas(nf.status)
                    const tomador = String(nf.emitente).split(" - ")[0]
                    return (
                      <tr key={nf.id} className="transition-colors hover:bg-slate-50">
                        <td className="px-4 py-2.5">
                          <p className="font-medium text-slate-900">{tomador}</p>
                          <p className="text-xs tabular-nums text-slate-500">#{nf.numero}</p>
                        </td>
                        <td className="px-4 py-2.5">
                          <div className="flex min-w-48 items-center" role="img" aria-label={`${concluidas} de ${ETAPAS.length} etapas concluídas`}>
                            {ETAPAS.map((Icon, i) => (
                              <div key={i} className={cn("flex items-center", i > 0 && "flex-1")}>
                                {i > 0 && <div className={cn("mx-1.5 h-px flex-1", i < concluidas ? "bg-blue-600" : "bg-slate-200")} />}
                                <Icon className={cn("h-4 w-4 shrink-0", i < concluidas ? "text-blue-600" : "text-slate-300")} />
                              </div>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
            <h3 className="text-sm font-semibold text-slate-900">Alertas</h3>
            {alerts.length > 0 && (
              <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium tabular-nums text-red-700">{alerts.length}</span>
            )}
          </div>
          {alerts.length === 0 ? (
            <div className="p-8 text-center text-slate-500">
              <CheckCircle2 className="mx-auto mb-2 h-6 w-6 text-emerald-500" />
              <p className="text-sm">Nenhum alerta crítico</p>
            </div>
          ) : (
            <ul className="max-h-[500px] divide-y divide-slate-100 overflow-auto">
              {alerts.map((a, i) => (
                <li key={i} className="px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className={cn("inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium", a.badge)}>
                      <AlertTriangle className="h-3 w-3" /> {a.type}
                    </span>
                    <span className="shrink-0 text-[11px] text-slate-500">{a.time}</span>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-snug text-slate-600">{a.message}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  )
}
