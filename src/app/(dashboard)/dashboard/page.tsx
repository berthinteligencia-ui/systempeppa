export const dynamic = "force-dynamic"

import { AlertTriangle } from "lucide-react"
import { getDashboardData } from "@/lib/actions/dashboard"
import { listNotasFiscais } from "@/lib/actions/nfs"
import { DashboardView } from "./view"

interface PageProps {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}

export default async function DashboardPage({ searchParams }: PageProps) {
  const params = await searchParams
  const month = params.month ? Number(params.month) : undefined
  const year = params.year ? Number(params.year) : undefined

  const [data, nfs] = await Promise.all([
    getDashboardData(month, year),
    listNotasFiscais(),
  ])

  if (!data) return (
    <div className="flex flex-col items-center justify-center p-12 text-center">
      <AlertTriangle className="mb-3 h-8 w-8 text-amber-500" />
      <h2 className="text-base font-semibold text-slate-900">Dados não disponíveis</h2>
      <p className="mt-1 max-w-md text-sm text-slate-500">
        Não foi possível carregar o painel. Verifique sua conexão ou se você possui uma empresa associada.
      </p>
    </div>
  )

  return <DashboardView data={data} nfs={nfs} />
}
