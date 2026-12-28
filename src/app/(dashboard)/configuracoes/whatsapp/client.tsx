"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { CheckCircle2, Loader2, PlugZap, QrCode } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

type Situacao = {
    status: "desconectado" | "conectando" | "conectado"
    numero?: string | null
    nome?: string | null
    erro?: string | null
    qrcode?: string | null
    paircode?: string | null
}

export function WhatsappClient() {
    const [situacao, setSituacao] = useState<Situacao | null>(null)
    const [foraDoAr, setForaDoAr] = useState<string | null>(null)
    const [erro, setErro] = useState<string | null>(null)
    const [ocupado, setOcupado] = useState(false)
    const [telefone, setTelefone] = useState("")
    const pedido = useRef(0)

    const consultar = useCallback(async () => {
        const meu = ++pedido.current
        try {
            const r = await fetch("/api/crm/whatsapp", { cache: "no-store" })
            const d = await r.json()
            if (meu !== pedido.current) return
            if (!r.ok) throw new Error(d.erro)
            setSituacao(d)
            setForaDoAr(null)
        } catch (e) {
            if (meu !== pedido.current) return
            setForaDoAr(e instanceof Error && e.message ? e.message : "Não foi possível consultar a conexão.")
        }
    }, [])

    // o QR code troca sozinho: consulta sempre, parando com a aba escondida
    useEffect(() => {
        let vivo = true
        let timer: ReturnType<typeof setTimeout>
        const ciclo = async () => {
            if (!document.hidden) await consultar()
            if (vivo) timer = setTimeout(ciclo, 2500)
        }
        void ciclo()
        return () => { vivo = false; clearTimeout(timer) }
    }, [consultar])

    async function agir(corpo: { acao: "conectar" | "desconectar"; telefone?: string }) {
        setOcupado(true)
        setErro(null)
        try {
            const r = await fetch("/api/crm/whatsapp", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) })
            const d = await r.json()
            if (!r.ok) throw new Error(d.erro)
            await consultar()
        } catch (e) {
            setErro(e instanceof Error && e.message ? e.message : "Não foi possível concluir.")
        } finally {
            setOcupado(false)
        }
    }

    const s = situacao

    return (
        <div className="mx-auto max-w-3xl space-y-4">
            <div>
                <h1 className="text-lg font-semibold tracking-tight text-slate-900">WhatsApp</h1>
                <p className="text-sm text-slate-500">Conecte o número da empresa que será usado no CRM</p>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
                {foraDoAr ? (
                    <div className="flex flex-col items-center gap-3 py-8 text-center">
                        <PlugZap className="h-8 w-8 text-slate-400" />
                        <p className="font-medium text-slate-900">{foraDoAr}</p>
                        <p className="text-sm text-slate-500">O QR code aparece aqui assim que o serviço estiver ligado.</p>
                    </div>
                ) : !s ? (
                    <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-blue-600" aria-label="Consultando" /></div>
                ) : s.status === "conectado" ? (
                    <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                            <CheckCircle2 className="h-8 w-8 text-emerald-600" />
                            <div>
                                <p className="font-medium text-slate-900">Conectado</p>
                                <p className="text-sm text-slate-500">{[s.nome, s.numero && `+${s.numero}`].filter(Boolean).join(" · ")}</p>
                            </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <Button asChild size="sm"><Link href="/crm">Abrir o CRM</Link></Button>
                            <Button variant="outline" size="sm" disabled={ocupado} onClick={() => {
                                if (confirm("Desconectar o WhatsApp? Será preciso ler o QR code de novo.")) void agir({ acao: "desconectar" })
                            }}>Desconectar</Button>
                        </div>
                    </div>
                ) : (
                    <div className="grid gap-8 sm:grid-cols-[1fr_auto]">
                        <div className="space-y-5">
                            <ol className="list-decimal space-y-2 pl-5 text-sm text-slate-700">
                                <li>Clique em <b>Gerar QR code</b>.</li>
                                <li>No celular, abra o WhatsApp e toque em <b>Aparelhos conectados</b>.</li>
                                <li>Toque em <b>Conectar aparelho</b> e aponte a câmera para o código.</li>
                            </ol>
                            <div className="flex flex-wrap gap-2">
                                <Button size="sm" disabled={ocupado} onClick={() => agir({ acao: "conectar" })}>
                                    {ocupado ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <QrCode className="mr-2 h-4 w-4" />}
                                    {s.status === "conectando" ? "Gerar novo QR code" : "Gerar QR code"}
                                </Button>
                                {s.status === "conectando" && (
                                    <Button variant="outline" size="sm" disabled={ocupado} onClick={() => agir({ acao: "desconectar" })}>Cancelar</Button>
                                )}
                            </div>
                            <form className="space-y-2 border-t border-slate-100 pt-4" onSubmit={e => { e.preventDefault(); void agir({ acao: "conectar", telefone }) }}>
                                <label htmlFor="fone-zap" className="text-sm text-slate-500">Sem câmera? Conecte por código:</label>
                                <div className="flex flex-wrap gap-2">
                                    <Input id="fone-zap" type="tel" required value={telefone} onChange={e => setTelefone(e.target.value)} placeholder="Telefone com DDD" className="h-9 w-48" />
                                    <Button type="submit" variant="outline" size="sm" disabled={ocupado}>Gerar código</Button>
                                </div>
                            </form>
                            {(erro || s.erro) && <p role="alert" className="text-sm text-red-600">{erro || s.erro}</p>}
                        </div>
                        <div className="flex h-64 w-64 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 p-3">
                            {s.qrcode ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={s.qrcode} alt="QR code para conectar o WhatsApp" className="h-full w-full" />
                            ) : s.paircode ? (
                                <p className="font-mono text-2xl font-semibold tracking-widest text-slate-900">{s.paircode}</p>
                            ) : s.status === "conectando" ? (
                                <Loader2 className="h-6 w-6 animate-spin text-blue-600" aria-label="Conectando" />
                            ) : (
                                <QrCode className="h-16 w-16 text-slate-300" />
                            )}
                        </div>
                    </div>
                )}
            </div>

            <p className="text-sm text-slate-500">
                Use um número só para o atendimento. Esta conexão funciona como o WhatsApp Web e não é a API oficial: envios em massa podem levar ao bloqueio do número.
            </p>
        </div>
    )
}
