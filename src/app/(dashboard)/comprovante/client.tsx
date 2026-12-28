"use client"

import { useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { AlertTriangle, CheckCircle2, FileText, FileUp, Loader2, SendHorizontal, X } from "lucide-react"
import { cn } from "@/lib/utils"
import { sendMassMessage, analisarESalvarComprovante, extractComprovanteData, saveComprovantes } from "@/lib/actions/comprovante"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
    AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog"

type Department = { id: string; name: string }
type CardId = "lote" | "comp"
type Resumo = { salvos: number; duplicados: number; semVinculo: number; falhas: string[] }

// Nomes esperados pelo serviço de análise
const BANCOS = ["BANCO DO BRASIL", "BRADESCO", "ITAÚ", "CAIXA ECONÔMICA", "SANTANDER", "MENTORE"]

const plural = (n: number, um: string, varios: string) => `${n} ${n === 1 ? um : varios}`

function fmtSize(b: number) {
    return b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / (1024 * 1024)).toFixed(1)} MB`
}

export function ComprovanteClient({ departments }: { departments: Department[] }) {
    const router = useRouter()

    const [files, setFiles] = useState<Record<CardId, File[]>>({ lote: [], comp: [] })
    const [bank, setBank] = useState("")
    const [analyzing, setAnalyzing] = useState<{ card: CardId; atual: number; total: number } | null>(null)
    const [resumo, setResumo] = useState<Resumo | null>(null)

    const [massUnit, setMassUnit] = useState("all")
    const [confirmMass, setConfirmMass] = useState(false)
    const [isSendingMass, setIsSendingMass] = useState(false)
    const [massResult, setMassResult] = useState<{ ok: boolean; text: string } | null>(null)

    const hoje = new Date()
    const competencia = hoje.toLocaleDateString("pt-BR", { month: "long", year: "numeric" })
    const massUnitName = massUnit === "all" ? "todas as unidades" : departments.find(d => d.id === massUnit)?.name ?? ""

    function addFiles(card: CardId, novos: File[]) {
        const pdfs = novos.filter(f => /\.pdf$/i.test(f.name))
        if (pdfs.length < novos.length) alert("Apenas arquivos PDF são aceitos.")
        setFiles(prev => {
            const jaTem = (f: File) => prev[card].some(p => p.name === f.name && p.size === f.size && p.lastModified === f.lastModified)
            return { ...prev, [card]: [...prev[card], ...pdfs.filter(f => !jaTem(f))] }
        })
    }

    function removeFile(card: CardId, index: number) {
        setFiles(prev => ({ ...prev, [card]: prev[card].filter((_, i) => i !== index) }))
    }

    async function processarLote(file: File, r: Resumo) {
        const formData = new FormData()
        formData.append("file", file)
        const records = await extractComprovanteData(formData, bank || undefined, "relatorio")
        const validos = (records ?? []).filter(rec => rec.situacao !== "ERRO_EXTRACAO")
        if (validos.length === 0) throw new Error("Nenhum registro encontrado")

        const saveForm = new FormData()
        saveForm.append("file", file)
        saveForm.append("records", JSON.stringify(validos.map(rec => ({ ...rec, fileName: file.name }))))
        const res = await saveComprovantes(saveForm)
        if (res.count + res.duplicates === 0) throw new Error("Nenhum registro salvo")
        r.salvos += res.count
        r.duplicados += res.duplicates
        r.semVinculo += validos.filter(rec => !rec.dbEmployeeId).length
    }

    async function processarIndividual(file: File, r: Resumo) {
        const formData = new FormData()
        formData.append("file", file)
        const res = await analisarESalvarComprovante(formData)
        if (res.alreadyExists) r.duplicados++
        else r.salvos++
        if (!res.employeeName) r.semVinculo++
    }

    async function analyzeFiles(card: CardId) {
        const fila = files[card]
        if (fila.length === 0 || analyzing) return
        setResumo(null)
        const r: Resumo = { salvos: 0, duplicados: 0, semVinculo: 0, falhas: [] }
        const comErro: File[] = []

        for (const [i, file] of fila.entries()) {
            setAnalyzing({ card, atual: i + 1, total: fila.length })
            try {
                await (card === "lote" ? processarLote(file, r) : processarIndividual(file, r))
            } catch (err) {
                console.error("Erro ao processar arquivo:", err)
                r.falhas.push(file.name)
                comErro.push(file)
            }
        }

        // Mantém na fila só o que falhou, para tentar de novo
        setFiles(prev => ({ ...prev, [card]: comErro }))
        setResumo(r)
        setAnalyzing(null)
        router.refresh()
    }

    async function handleSendMass() {
        setIsSendingMass(true)
        setMassResult(null)
        try {
            const res = await sendMassMessage({
                departmentId: massUnit,
                month: hoje.getMonth() + 1,
                year: hoje.getFullYear(),
            })
            setMassResult(res.success
                ? { ok: true, text: `${plural(res.count ?? 0, "funcionário incluído", "funcionários incluídos")} no envio.` }
                : { ok: false, text: res.message ?? "Não foi possível enviar." })
        } catch {
            setMassResult({ ok: false, text: "Erro ao enviar as mensagens. Verifique antes de tentar de novo, pois parte pode ter sido enviada." })
        } finally {
            setIsSendingMass(false)
        }
    }

    const progresso = (card: CardId) =>
        analyzing?.card === card ? `Analisando ${analyzing.atual} de ${analyzing.total}...` : null

    return (
        <div className="space-y-5">
            <div>
                <h1 className="text-lg font-semibold tracking-tight text-slate-900">Extrato em lote</h1>
                <p className="text-sm text-slate-500">Envie os PDFs do banco para vincular os comprovantes aos funcionários.</p>
            </div>

            {resumo && <ResumoAnalise resumo={resumo} onClose={() => setResumo(null)} />}

            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                <UploadCard
                    title="Relatório em lote"
                    description="Um PDF com os pagamentos de vários funcionários."
                    files={files.lote}
                    disabled={!!analyzing}
                    onAdd={f => addFiles("lote", f)}
                    onRemove={i => removeFile("lote", i)}
                >
                    <div className="space-y-1">
                        <Label htmlFor="banco-lote" className="text-xs font-normal text-slate-500">Banco de origem</Label>
                        <Select value={bank} onValueChange={setBank} disabled={!!analyzing}>
                            <SelectTrigger id="banco-lote" className="w-full"><SelectValue placeholder="Selecione..." /></SelectTrigger>
                            <SelectContent>
                                {BANCOS.map(b => <SelectItem key={b} value={b}>{b}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </div>
                    <Button className="mt-auto w-full" onClick={() => analyzeFiles("lote")} disabled={!!analyzing || !bank || files.lote.length === 0}>
                        {progresso("lote") ? <><Loader2 className="animate-spin" /> {progresso("lote")}</> : "Analisar relatório"}
                    </Button>
                </UploadCard>

                <UploadCard
                    title="Comprovantes individuais"
                    description="Um PDF por funcionário, vinculado pelo CPF."
                    files={files.comp}
                    disabled={!!analyzing}
                    onAdd={f => addFiles("comp", f)}
                    onRemove={i => removeFile("comp", i)}
                >
                    <Button className="mt-auto w-full" onClick={() => analyzeFiles("comp")} disabled={!!analyzing || files.comp.length === 0}>
                        {progresso("comp") ? <><Loader2 className="animate-spin" /> {progresso("comp")}</> : "Analisar comprovantes"}
                    </Button>
                </UploadCard>

                <section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 md:col-span-2 xl:col-span-1">
                    <div>
                        <h2 className="text-sm font-semibold text-slate-900">Avisar funcionários</h2>
                        <p className="text-[13px] text-slate-500">Mensagem para quem está ativo e com pagamento efetuado.</p>
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="unidade-envio" className="text-xs font-normal text-slate-500">Unidade</Label>
                        <Select value={massUnit} onValueChange={v => { setMassUnit(v); setMassResult(null) }} disabled={isSendingMass}>
                            <SelectTrigger id="unidade-envio" className="w-full min-w-0 [&>span]:min-w-0 [&>span]:truncate"><SelectValue /></SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">Todas as unidades</SelectItem>
                                {departments.map(d => <SelectItem key={d.id} value={d.id}>{d.name}</SelectItem>)}
                            </SelectContent>
                        </Select>
                    </div>
                    <p className="rounded-lg bg-slate-50 px-3 py-2 text-[13px] text-slate-600">
                        Olá! Seu comprovante de pagamento já está disponível no portal. Clique para ver.
                    </p>
                    {massResult && (
                        <p role="status" className={cn("rounded-lg px-3 py-2 text-[13px]", massResult.ok ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700")}>
                            {massResult.text}
                        </p>
                    )}
                    <Button variant="outline" className="mt-auto w-full" onClick={() => setConfirmMass(true)} disabled={isSendingMass}>
                        {isSendingMass ? <><Loader2 className="animate-spin" /> Enviando...</> : <><SendHorizontal /> Enviar mensagens</>}
                    </Button>
                </section>
            </div>

            <AlertDialog open={confirmMass} onOpenChange={setConfirmMass}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Enviar mensagens agora?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Os funcionários ativos e com pagamento efetuado de <strong>{massUnitName}</strong> receberão
                            o aviso referente a {competencia}. O envio não pode ser desfeito.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancelar</AlertDialogCancel>
                        <AlertDialogAction onClick={handleSendMass}>Enviar</AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    )
}

function UploadCard({ title, description, files, disabled, onAdd, onRemove, children }: {
    title: string; description: string; files: File[]; disabled: boolean
    onAdd: (files: File[]) => void; onRemove: (index: number) => void; children: React.ReactNode
}) {
    const inputRef = useRef<HTMLInputElement>(null)
    const [dragging, setDragging] = useState(false)

    return (
        <section className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4">
            <div>
                <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
                <p className="text-[13px] text-slate-500">{description}</p>
            </div>

            <input
                ref={inputRef} type="file" multiple accept=".pdf" className="hidden"
                onChange={e => { onAdd(Array.from(e.target.files ?? [])); e.target.value = "" }}
            />
            <button
                type="button"
                disabled={disabled}
                onClick={() => inputRef.current?.click()}
                onDragOver={e => { e.preventDefault(); if (!disabled) setDragging(true) }}
                onDragLeave={() => setDragging(false)}
                onDrop={e => { e.preventDefault(); setDragging(false); if (!disabled) onAdd(Array.from(e.dataTransfer.files)) }}
                className={cn(
                    "flex h-24 w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-sm text-slate-600 transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                    dragging ? "border-blue-500 bg-blue-50" : "border-slate-300 bg-slate-50 enabled:hover:border-blue-400 enabled:hover:bg-blue-50/50"
                )}
            >
                <FileUp className="h-4 w-4 text-blue-600" />
                <span>Arraste os PDFs ou <span className="font-medium text-blue-600">escolha</span></span>
            </button>

            {files.length > 0 && (
                <ul className="max-h-44 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
                    {files.map((f, i) => (
                        <li key={`${f.name}-${f.size}-${f.lastModified}`} className="flex items-center gap-2 px-3 py-1.5 text-[13px]">
                            <FileText className="h-4 w-4 shrink-0 text-slate-400" />
                            <span className="min-w-0 flex-1 truncate text-slate-900" title={f.name}>{f.name}</span>
                            <span className="shrink-0 text-xs tabular-nums text-slate-500">{fmtSize(f.size)}</span>
                            <button type="button" disabled={disabled} aria-label={`Remover ${f.name}`} onClick={() => onRemove(i)}
                                className="shrink-0 rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40">
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {children}
        </section>
    )
}

function ResumoAnalise({ resumo, onClose }: { resumo: Resumo; onClose: () => void }) {
    const { salvos, duplicados, semVinculo, falhas } = resumo
    const alerta = falhas.length > 0 || semVinculo > 0
    const Icon = alerta ? AlertTriangle : CheckCircle2
    const detalhes = [
        duplicados > 0 && plural(duplicados, "já existia", "já existiam"),
        semVinculo > 0 && plural(semVinculo, "sem funcionário vinculado", "sem funcionário vinculado"),
    ].filter(Boolean).join(" · ")

    return (
        <div role="status" className={cn("flex items-start gap-2.5 rounded-lg border px-3 py-2.5", alerta ? "border-amber-200 bg-amber-50" : "border-emerald-200 bg-emerald-50")}>
            <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", alerta ? "text-amber-600" : "text-emerald-600")} />
            <div className="min-w-0 flex-1 text-[13px] text-slate-600">
                <p className="text-sm font-medium text-slate-900">
                    {salvos > 0 ? plural(salvos, "comprovante salvo", "comprovantes salvos") : "Nenhum comprovante novo salvo"}
                </p>
                {detalhes && <p>{detalhes}</p>}
                {falhas.length > 0 && (
                    <p className="break-words">
                        Não foi possível processar: <span className="font-medium text-slate-900">{falhas.join(", ")}</span>. {falhas.length === 1 ? "O arquivo continua" : "Os arquivos continuam"} na lista para tentar de novo.
                    </p>
                )}
                <Link href="/funcionarios" className="font-medium text-blue-600 hover:underline">Ver funcionários</Link>
            </div>
            <button type="button" aria-label="Fechar aviso" onClick={onClose} className="shrink-0 rounded-md p-1 text-slate-400 hover:text-slate-700">
                <X className="h-4 w-4" />
            </button>
        </div>
    )
}
