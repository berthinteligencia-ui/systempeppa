"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2, PlugZap, RefreshCw, Users } from "lucide-react"
import { Button } from "@/components/ui/button"

type Recusado = { nome: string; motivo: string }

export function CrmClient({ podeSincronizar, contato }: { podeSincronizar: boolean; contato: string | null }) {
    const router = useRouter()
    const painel = useRef<HTMLIFrameElement>(null)
    const [url, setUrl] = useState<string | null>(null)
    const [erro, setErro] = useState<string | null>(null)
    const [carregando, setCarregando] = useState(true)
    const [versao, setVersao] = useState(0)
    const [enviando, setEnviando] = useState<number | null>(null)
    const [resultado, setResultado] = useState<{ enviados: number; recusados: Recusado[]; semTelefone: number; erro?: string } | null>(null)

    const abrir = useCallback(async (conversaDe: string | null = null) => {
        setCarregando(true)
        setErro(null)
        try {
            const r = await fetch("/api/crm/acesso", { method: "POST", cache: "no-store" })
            const d = await r.json()
            if (!r.ok) throw new Error(d.erro)
            setUrl(conversaDe ? `${d.url}&contato=${conversaDe}` : d.url)
            setVersao(v => v + 1) // o painel só lê um acesso novo ao ser recriado
        } catch (e) {
            setUrl(null)
            setErro(e instanceof Error && e.message ? e.message : "Não foi possível abrir o CRM.")
        } finally {
            setCarregando(false)
        }
    }, [])

    useEffect(() => { void abrir(contato) }, [abrir, contato]) // "Conversar" na página da pessoa já abre a conversa dela

    // "Ver página" dentro do painel: aceita só mensagem vinda do próprio painel
    useEffect(() => {
        if (!url) return
        const origem = new URL(url).origin
        const ouvir = (ev: MessageEvent) => {
            if (ev.origin !== origem || ev.source !== painel.current?.contentWindow) return
            const id = ev.data?.tipo === "crm-contato" ? ev.data.id : null
            if (typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)) router.push(`/crm/contato/${id}`)
        }
        window.addEventListener("message", ouvir)
        return () => window.removeEventListener("message", ouvir)
    }, [url, router])

    async function sincronizar() {
        setResultado(null)
        setEnviando(0)
        let enviados = 0
        const recusados: Recusado[] = []
        let semTelefone = 0
        let falha: string | undefined
        try {
            let de: number | null = 0
            while (de !== null) {
                const r: Response = await fetch(`/api/crm/funcionarios?de=${de}`, { method: "POST" })
                const d = await r.json()
                if (!r.ok) throw new Error(d.erro)
                enviados += d.enviados
                semTelefone += d.semTelefone ?? 0
                recusados.push(...d.recusados)
                setEnviando(enviados)
                de = d.proximo
            }
        } catch (e) {
            falha = e instanceof Error && e.message ? e.message : "Não foi possível concluir."
        }
        setResultado({ enviados, recusados, semTelefone, erro: falha })
        setEnviando(null)
        if (enviados > 0) void abrir() // mostra os contatos novos
    }

    return (
        <div className="flex h-full min-h-[480px] flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="text-lg font-semibold tracking-tight text-slate-900">CRM</h1>
                    <p className="text-sm text-slate-500">Atendimento aos funcionários pelo WhatsApp</p>
                </div>
                {url && (
                    <div className="flex flex-wrap gap-2">
                        {podeSincronizar && (
                            <Button variant="outline" size="sm" onClick={sincronizar} disabled={enviando !== null}>
                                {enviando !== null ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Users className="mr-2 h-4 w-4" />}
                                {enviando !== null ? `Enviando (${enviando})` : "Trazer funcionários"}
                            </Button>
                        )}
                        <Button variant="outline" size="sm" onClick={() => abrir()} disabled={carregando}>
                            <RefreshCw className="mr-2 h-4 w-4" /> Recarregar
                        </Button>
                    </div>
                )}
            </div>

            {resultado && (
                <div role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
                    <div className="flex items-start justify-between gap-3">
                        <p>
                            {resultado.enviados} funcionário(s) nos contatos.
                            {resultado.semTelefone > 0 && ` ${resultado.semTelefone} sem telefone no cadastro ficaram de fora.`}
                            {resultado.recusados.length > 0 && ` ${resultado.recusados.length} não entraram:`}
                            {resultado.erro && <span className="text-red-600"> {resultado.erro}</span>}
                        </p>
                        <button className="text-slate-500 hover:text-slate-900" onClick={() => setResultado(null)}>Fechar</button>
                    </div>
                    {resultado.recusados.length > 0 && (
                        <ul className="mt-2 max-h-32 overflow-auto text-slate-500">
                            {resultado.recusados.map((x, i) => <li key={i}>{x.nome}: {x.motivo}</li>)}
                        </ul>
                    )}
                </div>
            )}

            {url ? (
                <iframe
                    key={versao}
                    ref={painel}
                    src={url}
                    title="Painel do CRM"
                    referrerPolicy="no-referrer"
                    className="min-h-0 w-full flex-1 rounded-xl border border-slate-200 bg-white"
                />
            ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white p-8 text-center">
                    {carregando ? (
                        <Loader2 className="h-6 w-6 animate-spin text-blue-600" aria-label="Abrindo o CRM" />
                    ) : (
                        <>
                            <PlugZap className="h-8 w-8 text-slate-400" />
                            <div>
                                <p className="font-medium text-slate-900">{erro}</p>
                                <p className="mt-1 text-sm text-slate-500">As conversas aparecem aqui assim que o serviço estiver ligado.</p>
                            </div>
                            <Button variant="outline" size="sm" onClick={() => abrir()}>Tentar de novo</Button>
                        </>
                    )}
                </div>
            )}
        </div>
    )
}
