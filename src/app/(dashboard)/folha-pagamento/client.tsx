"use client"

import { useState, useRef, useCallback, useEffect, useMemo } from "react"
import { useSearchParams, useRouter, usePathname } from "next/navigation"
import {
    Search, Download, Save, Archive,
    FileSpreadsheet, CheckCircle2, X, Calendar, Building2, FileUp,
    AlertTriangle, UserPlus, Users, ChevronRight, ChevronDown, RotateCcw, Loader2, ShieldCheck,
    Trash2, Edit, Phone, Receipt, Maximize2, CirclePlus, Plus, Sparkles, Info, BellRing, Lightbulb,
    AlertCircle, Hash, Copy,
} from "lucide-react"
import * as XLSX from "xlsx"
import type * as ExcelJSTypes from "exceljs"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog"
import {
    Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { registerBatchFromPayroll, getEmployeeByCpf, updateEmployeesPhone, updateEmployeeName, updateEmployeeSalary, resetMonthlyStatus, updateEmployeesBankBatch } from "@/lib/actions/employees"
import {
    savePayrollAnalysis, listPayrollAnalyses, getPayrollAnalysis, deletePayrollAnalysis
} from "@/lib/actions/payroll"
import { updateNotaFiscalStatus } from "@/lib/actions/nfs"
import { buildTree, flattenTree, toTitleCase } from "@/lib/utils/departments"

// ─── Types ───────────────────────────────────────────────────────────────────

type Department = { id: string; name: string; parentId?: string | null }
type NfRow = { id: string; numero: string; emitente: string; valor: number | string; dataEmissao: Date | string; status: string }

type FoundRow = { id: string; nome: string; cpf: string; valor: number; sheet: string; telefone?: string; cargo?: string; bankName?: string; bankAgency?: string; bankAccount?: string; pix?: string; isInvalidCpf?: boolean; isMissingBank?: boolean; nameMismatch?: boolean; valueMismatch?: boolean; dbName?: string; dbSalary?: number; departmentId?: string }
type MissingRow = { cpf: string; nome: string; valor: number; sheet: string; telefone?: string; cargo?: string; bankName?: string; bankAgency?: string; bankAccount?: string; pix?: string; isInvalidCpf?: boolean; isMissingBank?: boolean }
type ExtraRow = { nome: string; cpfCnpj: string; valor: number; sheet: string; telefone?: string; cargo?: string; bankName?: string; bankAgency?: string; bankAccount?: string; pix?: string; isMissingBank?: boolean }
type SheetSummary = { sheet: string; count: number; total: number }
type PhoneUpdateRow = { id: string; nome: string; cpf: string; phoneInSheet: string }
type AnalysisResult = { found: FoundRow[]; missing: MissingRow[]; extras: ExtraRow[]; total: number; sheetSummary: SheetSummary[]; duplicates?: string[]; crossAbaDuplicates?: string[]; phoneUpdates?: PhoneUpdateRow[]; sheetsNeedingMapping?: SheetNeedingMapping[] }
type SheetDebug = { sheet: string; headers: string[]; totalRows: number; detected: { cpf: string | null; nome: string | null; valor: string | null; telefone: string | null; cargo: string | null; banco: string | null; agencia: string | null; conta: string | null; pix: string | null } }
type SheetNeedingMapping = { sheet: string; availableHeaders: string[]; undetected: string[] }
type ColumnHints = Record<string, Record<string, string>> // { sheetName: { cpf?: col, nome?: col, valor?: col, "__none__" = remove } }
type ExcludedRow = AnalyzedRow & { observacao: string }

type AnalyzedRow =
    | (FoundRow & { status: "found" })
    | (MissingRow & { status: "missing" })
    | (ExtraRow & { status: "extra"; cpf: string })

type Phase = "form" | "confirm" | "loading" | "pending" | "result"

// ─── Constants ───────────────────────────────────────────────────────────────

const MESES = [
    { value: "01", label: "Janeiro" }, { value: "02", label: "Fevereiro" },
    { value: "03", label: "Março" }, { value: "04", label: "Abril" },
    { value: "05", label: "Maio" }, { value: "06", label: "Junho" },
    { value: "07", label: "Julho" }, { value: "08", label: "Agosto" },
    { value: "09", label: "Setembro" }, { value: "10", label: "Outubro" },
    { value: "11", label: "Novembro" }, { value: "12", label: "Dezembro" },
]

const CURRENT_YEAR = new Date().getFullYear()
const ANOS = Array.from({ length: 5 }, (_, i) => CURRENT_YEAR - i)

function fmtBRL(n: number) {
    return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })
}
function fmtCpf(c: string) {
    if (c.length !== 11) return c
    return `${c.slice(0, 3)}.${c.slice(3, 6)}.${c.slice(6, 9)}-${c.slice(9)}`
}
function maskCpf(c: string) {
    const d = c.replace(/\D/g, "")
    if (d.length !== 11) return c
    return `${d.slice(0, 3)}.***.***-${d.slice(9)}`
}
function fmtFile(b: number) {
    if (b < 1024) return `${b} B`
    if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`
    return `${(b / (1024 * 1024)).toFixed(1)} MB`
}
function fmtDate(d: Date | string) {
    const dt = new Date(d)
    return dt.toLocaleDateString("pt-BR")
}
function getInitials(name: string) {
    if (!name) return "??"
    const parts = name.trim().split(" ")
    if (parts.length === 0) return "??"
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

// ─── Bank name normalization ──────────────────────────────────────────────────
// Maps raw bank name strings (from spreadsheets) to canonical bank names.
// Variations like "BRASIL", "BANCO DO BRASIL", "BB" all map to "Banco do Brasil".
// Strings that look like account numbers (CC: 12345-6) → "Não identificado".

const BANK_PATTERNS: [RegExp, string][] = [
    [/bradesco/i,                                                   "Bradesco"],
    [/banco.?do.?brasil|^brasil$|^bb$|^001$/i,                     "Banco do Brasil"],
    [/nubank|nubanck|nu.?pagamentos|nupag|^0?260$/i,               "Nubank"],
    [/caixa|cef|poupan.a.caixa|^104$/i,                           "Caixa Econômica Federal"],
    [/santander|^033$/i,                                           "Santander"],
    [/ita[uú]|^341$/i,                                             "Itaú"],
    [/\binter\b|^077$/i,                                           "Banco Inter"],
    [/\bnext\b/i,                                                  "Next"],
    [/\bneon\b/i,                                                  "Neon"],
    [/mercado.?pago/i,                                             "Mercado Pago"],
    [/banco.?c6|c6.?bank|c6.?s\.?a|^c6$|^336$/i,                 "Banco C6"],
    [/pagbank|pagseguro|pakbank|^290$/i,                           "PagBank"],
    [/nordeste|^004$/i,                                            "Banco do Nordeste"],
    [/picpay|pic.?pay/i,                                           "PicPay"],
    [/sicredi/i,                                                   "Sicredi"],
    [/sicoob/i,                                                    "Sicoob"],
    [/banco.?original|\boriginal\b|^212$/i,                        "Banco Original"],
    [/safra|^422$/i,                                               "Banco Safra"],
    [/btg.?pactual|^208$/i,                                        "BTG Pactual"],
    [/\bxp\b|^102$/i,                                              "XP"],
    [/\bstone\b|^197$/i,                                           "Stone"],
    [/banrisul|^041$/i,                                            "Banrisul"],
    [/unicred/i,                                                   "Unicred"],
    [/\bbs2\b|^218$/i,                                             "BS2"],
    [/will.?bank/i,                                                "Will Bank"],
    [/agi.?bank|agibank/i,                                         "Agibank"],
    [/creditas/i,                                                  "Creditas"],
    [/banco.?pan|\bpan\b|^623$/i,                                  "Banco Pan"],
    [/modal|^746$/i,                                               "Banco Modal"],
    [/c2.?bank/i,                                                  "C2 Bank"],
    [/^380$|limebank/i,                                            "PicPay Bank"],
    [/votorantim|^655$/i,                                          "Banco Votorantim"],
    [/daycoval|^707$/i,                                            "Banco Daycoval"],
    [/mentore/i,                                                   "MENTORE"],
    [/pix/i,                                                       "PIX"],
]

function normalizeBankName(raw: string | undefined | null): string {
    if (!raw || raw.trim() === "") return "Não informado"
    const s = raw.trim()
    // Looks like an account number (CC:, C/C:, or pure number with digits/dashes/dots)
    if (/^(cc:|c\/c:|conta |ag\.|agencia)/i.test(s)) return "Não identificado"
    if (/^\d[\d.\-/\s]*\d$/.test(s)) return "Não identificado"
    for (const [pattern, canonical] of BANK_PATTERNS) {
        if (pattern.test(s)) return canonical
    }
    return "Não identificado"
}

// ─── Component ───────────────────────────────────────────────────────────────

export function FolhaPagamentoClient({
    departments,
    nfs,
}: {
    departments: Department[]
    nfs: NfRow[]
}) {
    // Form state
    const [mes, setMes] = useState("")
    const [ano, setAno] = useState(String(CURRENT_YEAR))
    const [unidade, setUnidade] = useState("")
    const [unidadePrincipal, setUnidadePrincipal] = useState("")
    const [file, setFile] = useState<File | null>(null)
    const [isDragging, setIsDragging] = useState(false)
    const inputRef = useRef<HTMLInputElement>(null)

    // Phase & analysis state
    const [phase, setPhase] = useState<Phase>("form")
    const [result, setResult] = useState<AnalysisResult | null>(null)
    const [missing, setMissing] = useState<MissingRow[]>([])
    const [registering, setRegistering] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [debugInfo, setDebugInfo] = useState<SheetDebug[] | null>(null)
    const [phoneUpdates, setPhoneUpdates] = useState<PhoneUpdateRow[]>([])
    const [isUpdatingPhones, setIsUpdatingPhones] = useState(false)

    // Manual additions
    const [isAddingEmp, setIsAddingEmp] = useState(false)
    const [isAddingExtra, setIsAddingExtra] = useState(false)
    const [isAddingSheet, setIsAddingSheet] = useState(false)
    const [newSheetName, setNewSheetName] = useState("")
    const [manualForm, setManualForm] = useState({ nome: "", cpf: "", valor: "", sheet: "", id: "", telefone: "", cargo: "", bankName: "", bankAgency: "", bankAccount: "", pix: "" })
    const [extraForm, setExtraForm] = useState({ nome: "", cpfCnpj: "", valor: "", sheet: "", cargo: "", pix: "" })
    const [isSearchingCpf, setIsSearchingCpf] = useState(false)

    // AI chat
    const [aiMessages, setAiMessages] = useState<{ role: "user" | "assistant"; text: string; actionsCount?: number }[]>([])
    const [isAiAnalyzing, setIsAiAnalyzing] = useState(false)
    const [isAiOpen, setIsAiOpen] = useState(false)
    const [aiInput, setAiInput] = useState("")
    const aiChatEndRef = useRef<HTMLDivElement>(null)

    // Column mapping (when backend can't detect columns automatically)
    const [columnMappingSheets, setColumnMappingSheets] = useState<SheetNeedingMapping[] | null>(null)
    const [columnHints, setColumnHints] = useState<ColumnHints>({})
    // Column correction (post-analysis, user wants to fix wrong columns)
    const [isColumnCorrectionOpen, setIsColumnCorrectionOpen] = useState(false)
    const [correctionDraft, setCorrectionDraft] = useState<ColumnHints>({})

    // Sheet filter
    const [selectedSheet, setSelectedSheet] = useState<string | null>(null)

    // History & Closing
    const [analysisId, setAnalysisId] = useState<string | null>(null)
    const [isSaving, setIsSaving] = useState(false)
    const [history, setHistory] = useState<any[]>([])
    const [isHistoryOpen, setIsHistoryOpen] = useState(false)
    const [isLoadingHistory, setIsLoadingHistory] = useState(false)
    const [historyFilterUnit, setHistoryFilterUnit] = useState<string | null>(null)
    const [historySearchQuery, setHistorySearchQuery] = useState("")
    const [historyFilterMonth, setHistoryFilterMonth] = useState("")
    const [historyFilterYear, setHistoryFilterYear] = useState("")
    const [selectedHistoryIds, setSelectedHistoryIds] = useState<Set<string>>(new Set())
    const [isMergeExporting, setIsMergeExporting] = useState(false)
    const [showSaveModal, setShowSaveModal] = useState(false)
    const [folhaNome, setFolhaNome] = useState("")
    const [viewFilter, setViewFilter] = useState("GERAL")
    const [excludedRows, setExcludedRows] = useState<ExcludedRow[]>([])
    const activeMissing = useMemo(() => {
        return missing.filter(m => !excludedRows.some(ex => ex.cpf === m.cpf && ex.sheet === m.sheet && ex.nome === m.nome))
    }, [missing, excludedRows])
    const [pendingExclude, setPendingExclude] = useState<{ row: AnalyzedRow; autoReason: string } | null>(null)
    const [excludeReasonInput, setExcludeReasonInput] = useState("")
    const [isErrorCorrectionOpen, setIsErrorCorrectionOpen] = useState(false)
    const [selectedErrorRows, setSelectedErrorRows] = useState<string[]>([])
    const [ignoredBankCpfs, setIgnoredBankCpfs] = useState<string[]>([])
    const [newlyRegisteredCpfs, setNewlyRegisteredCpfs] = useState<Set<string>>(new Set())
    // Chave: "${tabId}::${sheet}::${cpf||nome}" — marca erros ignorados sem excluir da folha
    const [ignoredErrorKeys, setIgnoredErrorKeys] = useState<Set<string>>(new Set())
    
    // Bank Update
    const [isBankUpdateOpen, setIsBankUpdateOpen] = useState(false)
    const [bankUpdateTarget, setBankUpdateTarget] = useState<"ALL" | "SELECTED" | string>("ALL")
    const [bankUpdateSelectedIds, setBankUpdateSelectedIds] = useState<string[]>([])
    const [isUpdatingBank, setIsUpdatingBank] = useState(false)
    const [bankUpdateForm, setBankUpdateForm] = useState({ bankName: "", bankAgency: "", bankAccount: "", pixKey: "" })

    const searchParams = useSearchParams()
    const router = useRouter()
    const pathname = usePathname()

    useEffect(() => {
        const action = searchParams.get("action")
        const unidadeId = searchParams.get("unidadeId")
        if (action === "history") {
            setHistoryFilterUnit(unidadeId)
            openHistory()
            const params = new URLSearchParams(searchParams.toString())
            params.delete("action"); params.delete("unidadeId")
            const query = params.toString() ? `?${params.toString()}` : ""
            router.replace(`${pathname}${query}`, { scroll: false })
        }
    }, [searchParams])

    // Cascata de unidades (mesmo padrão de funcionários)
    const principalTree = useMemo(
        () => buildTree(departments.map(d => ({ ...d, _count: { employees: 0 }, active: true }))) as any[],
        [departments]
    )
    const selectedPrincipalNode = useMemo(
        () => principalTree.find((r: any) => r.id === unidadePrincipal) ?? null,
        [principalTree, unidadePrincipal]
    )
    const subUnitList = useMemo(
        () => flattenTree(selectedPrincipalNode?.children ?? [], 0) as any[],
        [selectedPrincipalNode]
    )

    // Derived
    const mesLabel = MESES.find((m) => m.value === mes)?.label ?? ""
    const unidadeLabel = departments.find((d) => d.id === unidade)?.name ?? ""
    const canSubmit = !!mes && !!unidade && !!file

    const [selectedNfId, setSelectedNfId] = useState<string | null>(null)


    /** Sobe a hierarquia até a unidade principal. */
    function rootUnitId(id: string): string {
        const seen = new Set<string>()
        let current = departments.find(d => d.id === id)
        while (current?.parentId && !seen.has(current.id)) {
            seen.add(current.id)
            const parent = departments.find(d => d.id === current!.parentId)
            if (!parent) break
            current = parent
        }
        return current?.id ?? id
    }

    function handleSelectNf(id: string) {
        setSelectedNfId(id || null)
        const nf = nfs.find(n => n.id === id)
        if (!nf) return
        // Preenche unidade e competência com base na NF selecionada
        const dept = departments.find(d => d.name === nf.emitente.split(" - ")[0].trim())
        if (dept) { setUnidade(dept.id); setUnidadePrincipal(rootUnitId(dept.id)) }
        const nfDate = new Date(nf.dataEmissao)
        setMes(String(nfDate.getMonth() + 1).padStart(2, "0"))
        setAno(String(nfDate.getFullYear()))
    }

    // ── File handlers ──────────────────────────────────────────────────────────
    const handleFile = (f: File) => {
        if (!/\.(xlsx|xls|csv)$/i.test(f.name)) {
            alert("Por favor, envie apenas arquivos Excel (.xlsx, .xls) ou CSV.")
            return
        }
        setFile(f)
        setAnalysisId(null)
        setError(null)
    }

    const onDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault(); setIsDragging(false)
        const f = e.dataTransfer.files[0]; if (f) handleFile(f)
    }, [])

    // ── Analysis flow ──────────────────────────────────────────────────────────
    function handleAnalyzeClick() {
        if (!file) return
        if (!unidade) { setError("Selecione a unidade antes de analisar."); return }
        if (!mes) { setError("Selecione o mês antes de analisar."); return }
        setError(null)
        confirmAndAnalyze()
    }

    async function confirmAndAnalyze(hints?: ColumnHints) {
        if (!file) return
        setPhase("loading")
        setError(null)
        setDebugInfo(null)
        try {
            const fd = new FormData()
            fd.append("file", file)
            fd.append("mes", mes)
            fd.append("ano", ano)
            fd.append("unidade", unidade)
            const activeHints = hints ?? columnHints
            if (Object.keys(activeHints).length > 0) {
                fd.append("columnHints", JSON.stringify(activeHints))
            }
            const res = await fetch("/api/folha/analyze", { method: "POST", body: fd })
            const data = await res.json()
            if (!res.ok) {
                if (data.needsColumnMapping && data.sheetsNeedingMapping?.length > 0) {
                    // Backend couldn't detect columns — ask the user to map them
                    if (data.debug) setDebugInfo(data.debug as SheetDebug[])
                    setColumnMappingSheets(data.sheetsNeedingMapping)
                    setPhase("form")
                    return
                }
                setError(data.error ?? "Erro ao analisar.")
                if (data.debug) setDebugInfo(data.debug as SheetDebug[])
                setPhase("form"); return
            }
            setResult(data)
            setMissing(data.missing)
            setExcludedRows([])
            setViewFilter("GERAL")
            setSelectedSheet(null)
            setPhoneUpdates(data.phoneUpdates ?? [])
            setDebugInfo(data.debug as SheetDebug[])
            // Show column mapping dialog for any sheets that still need it (but analysis still ran for others)
            if (data.sheetsNeedingMapping?.length > 0) {
                setColumnMappingSheets(data.sheetsNeedingMapping)
            }
            setPhase(data.missing.length > 0 ? "pending" : "result")
        } catch (e: any) {
            setError(e?.message ?? "Falha na conexão. Tente novamente.")
            setPhase("form")
        }
    }

    async function handleBankUpdate() {
        if (!bankUpdateForm.bankName) { alert("Selecione o banco"); return }
        const isMentoreOrPix = bankUpdateForm.bankName === "MENTORE" || bankUpdateForm.bankName === "PIX";
        if (!isMentoreOrPix) {
            if (!bankUpdateForm.bankAgency || !bankUpdateForm.bankAccount) {
                alert("Agência e Conta são obrigatórios para este banco")
                return
            }
        }
        if (bankUpdateForm.bankName === "PIX" && !bankUpdateForm.pixKey) {
            alert("Chave PIX é obrigatória para a opção PIX")
            return
        }

        setIsUpdatingBank(true)
        try {
            let ids: string[] = []
            if (bankUpdateTarget === "ALL") {
                ids = resultRows
                    .filter(r => (r as any).isMissingBank && r.status === "found")
                    .map(r => (r as FoundRow).id)
                    .filter(Boolean) as string[]
            } else if (bankUpdateTarget === "SELECTED") {
                ids = bankUpdateSelectedIds
            } else {
                ids = [bankUpdateTarget]
            }

            console.log("[BankUpdate] target:", bankUpdateTarget, "ids:", ids.length, ids.slice(0, 3))

            if (ids.length === 0) {
                // Tenta fallback: pega todos os isMissingBank found independente do target
                const fallback = resultRows
                    .filter(r => (r as any).isMissingBank && r.status === "found")
                    .map(r => (r as FoundRow).id)
                    .filter(Boolean) as string[]
                if (fallback.length > 0 && bankUpdateTarget !== "ALL") {
                    // Confirma antes de usar fallback
                }
                alert(`Nenhum ID encontrado para atualizar.\nTarget: ${bankUpdateTarget}\nSelecionados: ${bankUpdateSelectedIds.length}\nFound com banco faltando: ${fallback.length}`)
                setIsBankUpdateOpen(false)
                setIsUpdatingBank(false)
                return
            }

            await updateEmployeesBankBatch(ids, bankUpdateForm)

            // Atualiza estado local sem re-analisar
            if (result) {
                const idSet = new Set(ids)
                const newFound = result.found.map(r => {
                    if (!idSet.has(r.id)) return r
                    return {
                        ...r,
                        bankName: bankUpdateForm.bankName,
                        bankAgency: bankUpdateForm.bankAgency,
                        bankAccount: bankUpdateForm.bankAccount,
                        pix: bankUpdateForm.pixKey || r.pix,
                        isMissingBank: false,
                    }
                })
                setResult({ ...result, found: newFound })
            }
            setSelectedErrorRows([])
            setIsBankUpdateOpen(false)
        } catch (e: any) {
            alert("Erro ao atualizar: " + e?.message)
        } finally {
            setIsUpdatingBank(false)
        }
    }

    async function handleRegisterAll() {
        // Bloqueia apenas erros críticos não ignorados (CPF inválido, duplicatas, extras sem CPF)
        if (nonRegistrationBlockingErrors > 0) {
            alert(`Não é possível cadastrar novos funcionários enquanto houverem ${nonRegistrationBlockingErrors} pendências críticas (CPFs inválidos, duplicados ou registros sem CPF) na planilha. Resolva, exclua ou ignore os registros problemáticos primeiro.`);
            return;
        }

        // Filtra apenas quem tem nome e CPF preenchidos (garantia extra)
        const toRegister = activeMissing.filter(m => m.nome && m.cpf)
        
        if (toRegister.length === 0) {
            alert("Não existem novos funcionários válidos para cadastrar automaticamente.");
            return
        }

        setRegistering(true)
        try {
            await registerBatchFromPayroll(toRegister.map(({ cpf, nome, valor, telefone, cargo, bankName, bankAgency, bankAccount, pix }) => ({
                cpf, nome, valor, telefone, cargo, bankName, bankAgency, bankAccount, pixKey: pix
            })), unidade)
            
            // Atualiza estado local sem re-analisar o arquivo, assim as exclusões anteriores são preservadas
            if (result) {
                const registeredCpfs = new Set(toRegister.map(r => r.cpf));
                const newFound = [...result.found];
                const newMissing = result.missing.filter(m => !registeredCpfs.has(m.cpf));
                
                toRegister.forEach(m => {
                    newFound.push({
                        ...m,
                        id: `registered-${Date.now()}-${Math.random()}`,
                        dbName: m.nome,
                        dbSalary: m.valor,
                        status: "found",
                        isMissingBank: m.isMissingBank,
                        nameMismatch: false,
                        valueMismatch: false,
                        isInvalidCpf: false
                    } as FoundRow & { status: "found" });
                });

                setResult({
                    ...result,
                    found: newFound,
                    missing: newMissing
                });
                setMissing(newMissing);
            }
            setNewlyRegisteredCpfs(prev => new Set([...prev, ...toRegister.map(r => r.cpf)]))
            alert(`${toRegister.length} funcionários cadastrados com sucesso!`);
            setPhase("result")
        } catch (err: any) {
            alert("Erro ao cadastrar funcionários: " + (err.message || "Erro desconhecido"));
        } finally { setRegistering(false) }
    }

    function handleIgnoreAndContinue() { setPhase("result") }

    function handleRestoreRow(row: AnalyzedRow) {
        if (!result) return
        setExcludedRows(prev => prev.filter(r => !(r.cpf === row.cpf && r.sheet === row.sheet)))
        
        const newResult = { ...result }
        const originalStatus = (row as any).originalStatus || ((row as any).status === "excluded" ? "found" : (row.status === "missing" ? "missing" : "found"))
        const restoredRow = { ...row, status: originalStatus }
        
        if (originalStatus === "found") newResult.found.push(restoredRow as FoundRow)
        else if (originalStatus === "missing") {
            newResult.missing.push(restoredRow as MissingRow)
            setMissing(prev => [...prev, restoredRow as MissingRow])
        } else if (originalStatus === "extra") {
            if (!newResult.extras) newResult.extras = []
            newResult.extras.push(restoredRow as any)
        }
        
        newResult.total += row.valor
        setResult(newResult)
    }

    async function handleUpdatePhones() {
        setIsUpdatingPhones(true)
        try {
            await updateEmployeesPhone(phoneUpdates.map(u => ({ id: u.id, phone: u.phoneInSheet })))
            setPhoneUpdates([])
        } catch (err: any) {
            alert("Erro ao atualizar telefones: " + err.message)
        } finally { setIsUpdatingPhones(false) }
    }

    function reset() {
        setMes(""); setAno(String(CURRENT_YEAR)); setUnidade(""); setUnidadePrincipal(""); setFile(null)
        setResult(null); setMissing([]); setPhase("form"); setError(null); setDebugInfo(null); setPhoneUpdates([]); setColumnMappingSheets(null); setColumnHints({})
        setManualForm({ nome: "", cpf: "", valor: "", sheet: "", id: "", telefone: "", cargo: "", bankName: "", bankAgency: "", bankAccount: "", pix: "" })
        setExtraForm({ nome: "", cpfCnpj: "", valor: "", sheet: "", cargo: "", pix: "" })
        setNewSheetName(""); setSelectedSheet(null); setSelectedNfId(null); setAnalysisId(null); setIgnoredBankCpfs([]); setNewlyRegisteredCpfs(new Set()); setIgnoredErrorKeys(new Set())
    }

    function detectExcludeReason(row: AnalyzedRow): string {
        const reasons: string[] = []
        if ((row as any).isInvalidCpf)  reasons.push("CPF inválido")
        if (row.status === "found" && (row as FoundRow).nameMismatch) reasons.push("Divergência de nome")
        if (duplicateCpfSet.has(`${row.sheet}::${row.cpf}`) || crossAbaDuplicateSet.has(row.cpf) || duplicateNomeSet.has((row.nome || "").toLowerCase().trim())) {
            reasons.push("Duplicidade")
        }
        if (row.status === "extra")      reasons.push("Sem CPF cadastrado")
        if (row.status === "missing")    reasons.push("Não cadastrado no sistema")
        if (row.valor === 0)             reasons.push("Valor zerado")
        return reasons.join(", ")
    }

    function doExcludeRow(row: AnalyzedRow, observacao: string) {
        if (!result) return
        const newResult = { ...result }
        let newMissing = [...missing]

        if (row.status === "found") {
            const idx = newResult.found.findIndex(r => r.cpf === row.cpf && r.sheet === row.sheet)
            if (idx !== -1) newResult.found.splice(idx, 1)
        } else if (row.status === "missing") {
            const idx = newResult.missing.findIndex(r => r.cpf === row.cpf && r.sheet === row.sheet)
            if (idx !== -1) newResult.missing.splice(idx, 1)
            const midx = newMissing.findIndex(r => r.cpf === row.cpf && r.sheet === row.sheet)
            if (midx !== -1) newMissing.splice(midx, 1)
        } else if (row.status === "extra") {
            const idx = (newResult.extras || []).findIndex(r => r.cpfCnpj === row.cpf && r.sheet === row.sheet)
            if (idx !== -1) newResult.extras.splice(idx, 1)
        }

        setExcludedRows(prev => [...prev, { ...row, status: "excluded" as any, observacao }])

        // Update total
        newResult.total -= row.valor

        // Recalculate sheetSummary to be sure
        const sheetMap = new Map<string, { count: number; total: number }>()
        const all = [
            ...newResult.found,
            ...newMissing,
            ...(newResult.extras || []).map(r => ({ ...r, cpf: r.cpfCnpj }))
        ]
        all.forEach(r => {
            const entry = sheetMap.get(r.sheet) || { count: 0, total: 0 }
            entry.count++; entry.total += r.valor
            sheetMap.set(r.sheet, entry)
        })
        newResult.sheetSummary = Array.from(sheetMap.entries()).map(([sheet, data]) => ({ sheet, ...data }))
        
        // If the selected sheet is now empty, reset filter
        if (selectedSheet && !newResult.sheetSummary.some(s => s.sheet === selectedSheet)) {
            setSelectedSheet(null)
        }

        setResult(newResult)
        setMissing(newMissing)
    }

    function doExcludeRowsBatch(rows: AnalyzedRow[], observacao: string | ((row: AnalyzedRow) => string)) {
        if (!result || rows.length === 0) return

        const newResult = { ...result }
        let newMissing = [...missing]

        for (const row of rows) {
            if (row.status === "found") {
                const idx = newResult.found.findIndex(r => r.cpf === row.cpf && r.sheet === row.sheet)
                if (idx !== -1) newResult.found.splice(idx, 1)
            } else if (row.status === "missing") {
                const idx = newResult.missing.findIndex(r => r.cpf === row.cpf && r.sheet === row.sheet)
                if (idx !== -1) newResult.missing.splice(idx, 1)
                const midx = newMissing.findIndex(r => r.cpf === row.cpf && r.sheet === row.sheet)
                if (midx !== -1) newMissing.splice(midx, 1)
            } else if (row.status === "extra") {
                const idx = (newResult.extras || []).findIndex(r => r.cpfCnpj === row.cpf && r.sheet === row.sheet)
                if (idx !== -1) newResult.extras.splice(idx, 1)
            }
        }

        newResult.total = rows.reduce((acc, r) => acc - r.valor, newResult.total)

        const sheetMap = new Map<string, { count: number; total: number }>()
        const all = [
            ...newResult.found,
            ...newMissing,
            ...(newResult.extras || []).map(r => ({ ...r, cpf: r.cpfCnpj }))
        ]
        all.forEach(r => {
            const entry = sheetMap.get(r.sheet) || { count: 0, total: 0 }
            entry.count++; entry.total += r.valor
            sheetMap.set(r.sheet, entry)
        })
        newResult.sheetSummary = Array.from(sheetMap.entries()).map(([sheet, data]) => ({ sheet, ...data }))

        setResult(newResult)
        setMissing(newMissing)
        setExcludedRows(prev => {
            const existing = new Set(prev.map(r => `${r.cpf}::${r.sheet}::${r.nome}`))
            const toAdd = rows
                .filter(r => !existing.has(`${r.cpf}::${r.sheet}::${r.nome}`))
                .map(r => ({
                    ...r,
                    status: "excluded" as any,
                    observacao: typeof observacao === "function" ? observacao(r) : observacao,
                }))
            return [...prev, ...toAdd]
        })
    }

    function handleDeleteRow(row: AnalyzedRow) {
        if (!result) return
        const autoReason = detectExcludeReason(row)
        if (autoReason) {
            // Has an auto-detected reason — confirm and proceed
            if (!confirm(`Excluir "${row.nome}"?\nMotivo detectado: ${autoReason}`)) return
            doExcludeRow(row, autoReason)
        } else {
            // No auto reason — ask the user
            setExcludeReasonInput("")
            setPendingExclude({ row, autoReason: "" })
        }
    }

    function handleMergeDuplicates(cpf: string) {
        if (!result) return
        const rowsToMerge = resultRows.filter(r => r.cpf === cpf)
        if (rowsToMerge.length <= 1) return

        if (!confirm(`Deseja mesclar ${rowsToMerge.length} entradas do CPF ${fmtCpf(cpf)}? Os valores serão somados em uma única entrada.`)) return

        const totalValue = rowsToMerge.reduce((sum, r) => sum + r.valor, 0)
        
        const newResult = { ...result }
        let newMissing = [...missing]

        // Find a principal row from original arrays
        const fPrincipal = newResult.found.find(r => r.cpf === cpf)
        const mPrincipal = newResult.missing.find(r => r.cpf === cpf)
        
        if (fPrincipal) {
            fPrincipal.valor = totalValue
            newResult.found = newResult.found.filter(r => r.cpf !== cpf || r === fPrincipal)
            newResult.missing = newResult.missing.filter(r => r.cpf !== cpf)
            newMissing = newMissing.filter(r => r.cpf !== cpf)
        } else if (mPrincipal) {
            mPrincipal.valor = totalValue
            newResult.missing = newResult.missing.filter(r => r.cpf !== cpf || r === mPrincipal)
            newMissing = newMissing.filter(r => r.cpf !== cpf || (r.cpf === cpf && r.sheet === mPrincipal.sheet)) // heuristic for matching in missing array
            newResult.found = newResult.found.filter(r => r.cpf !== cpf)
        }

        // Recalculate sheetSummary
        const sheetMap = new Map<string, { count: number; total: number }>()
        const all = [
            ...newResult.found,
            ...newMissing,
            ...(newResult.extras || []).map(r => ({ ...r, cpf: r.cpfCnpj }))
        ]
        all.forEach(r => {
            const entry = sheetMap.get(r.sheet) || { count: 0, total: 0 }
            entry.count++; entry.total += r.valor
            sheetMap.set(r.sheet, entry)
        })
        newResult.sheetSummary = Array.from(sheetMap.entries()).map(([sheet, data]) => ({ sheet, ...data }))

        setResult(newResult)
        setMissing(newMissing)
    }

    function handleMergeDuplicatesByName(nome: string) {
        if (!result) return
        const nKey = nome.toLowerCase().trim()
        const rowsToMerge = resultRows.filter(r => r.nome.toLowerCase().trim() === nKey)
        if (rowsToMerge.length <= 1) return

        if (!confirm(`Deseja mesclar ${rowsToMerge.length} entradas com o nome "${nome}"? Os valores serão somados em uma única entrada.`)) return

        const totalValue = rowsToMerge.reduce((sum, r) => sum + r.valor, 0)
        
        const newResult = { ...result }
        let newMissing = [...missing]

        // Find a principal row
        const fPrincipal = newResult.found.find(r => r.nome.toLowerCase().trim() === nKey)
        const mPrincipal = newResult.missing.find(r => r.nome.toLowerCase().trim() === nKey)
        const ePrincipal = (newResult.extras || []).find(r => r.nome.toLowerCase().trim() === nKey)
        
        if (fPrincipal) {
            fPrincipal.valor = totalValue
            newResult.found = newResult.found.filter(r => r.nome.toLowerCase().trim() !== nKey || r === fPrincipal)
            newResult.missing = newResult.missing.filter(r => r.nome.toLowerCase().trim() !== nKey)
            newMissing = newMissing.filter(r => r.nome.toLowerCase().trim() !== nKey)
            newResult.extras = (newResult.extras || []).filter(r => r.nome.toLowerCase().trim() !== nKey)
        } else if (mPrincipal) {
            mPrincipal.valor = totalValue
            newResult.missing = newResult.missing.filter(r => r.nome.toLowerCase().trim() !== nKey || r === mPrincipal)
            newMissing = newMissing.filter(r => r.nome.toLowerCase().trim() !== nKey || (r.nome.toLowerCase().trim() === nKey && r.sheet === mPrincipal.sheet))
            newResult.found = newResult.found.filter(r => r.nome.toLowerCase().trim() !== nKey)
            newResult.extras = (newResult.extras || []).filter(r => r.nome.toLowerCase().trim() !== nKey)
        } else if (ePrincipal) {
            ePrincipal.valor = totalValue
            newResult.extras = (newResult.extras || []).filter(r => r.nome.toLowerCase().trim() !== nKey || r === ePrincipal)
            newResult.found = newResult.found.filter(r => r.nome.toLowerCase().trim() !== nKey)
            newResult.missing = newResult.missing.filter(r => r.nome.toLowerCase().trim() !== nKey)
            newMissing = newMissing.filter(r => r.nome.toLowerCase().trim() !== nKey)
        }

        // Recalculate sheetSummary
        const sheetMap = new Map<string, { count: number; total: number }>()
        const all = [
            ...newResult.found,
            ...newMissing,
            ...(newResult.extras || []).map(r => ({ ...r, cpf: r.cpfCnpj }))
        ]
        all.forEach(r => {
            const entry = sheetMap.get(r.sheet) || { count: 0, total: 0 }
            entry.count++; entry.total += r.valor
            sheetMap.set(r.sheet, entry)
        })
        newResult.sheetSummary = Array.from(sheetMap.entries()).map(([sheet, data]) => ({ sheet, ...data }))

        setResult(newResult)
        setMissing(newMissing)
    }

    async function executeSaveClosing(nome: string, missingOverride?: MissingRow[]) {
        if (!result) return
        const missingToSave = missingOverride ?? activeMissing
        setIsSaving(true)
        try {
            const { id: savedId } = await savePayrollAnalysis({
                id: analysisId || undefined,
                month: parseInt(mes), year: parseInt(ano),
                departmentId: unidade || null,
                total: result.total,
                analysisData: {
                    nome,
                    found: result.found,
                    missing: missingToSave,
                    extras: result.extras || [],
                    excluded: excludedRows,
                    sheetSummary: result.sheetSummary
                }
            })
            setAnalysisId(savedId)
            setFolhaNome(nome)
            if (selectedNfId) {
                await updateNotaFiscalStatus(selectedNfId, "ANALISADA")
            }
            setHistory(await listPayrollAnalyses())
            alert("Folha salva com sucesso!")
        } catch (err: any) {
            alert("Erro ao salvar: " + err.message)
        } finally { setIsSaving(false) }
    }

    function handleSaveClosing() {
        if (!result) return
        setShowSaveModal(true)
    }

    async function handleReconcileName(row: FoundRow) {
        if (!confirm(`Deseja atualizar o nome de "${row.dbName}" para "${row.nome}" no sistema?`)) return
        try {
            await updateEmployeeName(row.id, row.nome)
            // Update local state without full reload
            if (result) {
                const newResult = { ...result }
                const idx = newResult.found.findIndex(r => r.id === row.id)
                if (idx !== -1) {
                    newResult.found[idx].dbName = row.nome
                    newResult.found[idx].nameMismatch = false
                }
                setResult(newResult)
            }
            alert("Nome atualizado com sucesso!")
        } catch (err: any) {
            alert("Erro ao atualizar nome: " + err.message)
        }
    }

    async function handleReconcileSalary(row: FoundRow) {
        if (!confirm(`Deseja atualizar o salário de "${row.nome}" de ${fmtBRL(row.dbSalary || 0)} para ${fmtBRL(row.valor)} no sistema?`)) return
        try {
            await updateEmployeeSalary(row.id, row.valor)
            // Update local state
            if (result) {
                const newResult = { ...result }
                const idx = newResult.found.findIndex(r => r.id === row.id)
                if (idx !== -1) {
                    newResult.found[idx].dbSalary = row.valor
                    newResult.found[idx].valueMismatch = false
                }
                setResult(newResult)
            }
            alert("Salário atualizado com sucesso!")
        } catch (err: any) {
            alert("Erro ao atualizar salário: " + err.message)
        }
    }

    function applyAiActions(actions: any[]): number {
        if (!result) return 0
        let count = 0
        let newFound = result.found.map(r => ({ ...r }))
        let newMissing = missing.map(r => ({ ...r }))
        let newExtras = (result.extras || []).map(r => ({ ...r }))

        for (const action of actions) {
            if (action.type === "update_valor") {
                const fi = newFound.findIndex(r => r.cpf === action.cpf && r.sheet === action.sheet)
                if (fi !== -1) { newFound[fi].valor = action.newValor; count++ }
                const mi = newMissing.findIndex(r => r.cpf === action.cpf && r.sheet === action.sheet)
                if (mi !== -1) { newMissing[mi].valor = action.newValor; count++ }
            } else if (action.type === "remove_row") {
                const beforeFound = newFound.length
                const beforeMissing = newMissing.length
                const beforeExtras = newExtras.length
                
                // Track removed
                const removedFound = newFound.filter(r => r.cpf === action.cpf && r.sheet === action.sheet)
                const removedMissing = newMissing.filter(r => r.cpf === action.cpf && r.sheet === action.sheet)
                const removedExtras = newExtras.filter((r: any) => r.cpfCnpj === action.cpf && r.sheet === action.sheet)
                
                newFound = newFound.filter(r => !(r.cpf === action.cpf && r.sheet === action.sheet))
                newMissing = newMissing.filter(r => !(r.cpf === action.cpf && r.sheet === action.sheet))
                newExtras = newExtras.filter((r: any) => !(r.cpfCnpj === action.cpf && r.sheet === action.sheet))
                
                if (newFound.length < beforeFound || newMissing.length < beforeMissing || newExtras.length < beforeExtras) {
                    count++
                    setExcludedRows(prev => [...prev, ...[...removedFound, ...removedMissing].map(r => ({ ...r, status: "excluded" as any, observacao: "Removido pela IA" })), ...removedExtras.map((r: any) => ({ ...r, cpf: r.cpfCnpj ?? "", status: "excluded" as any, observacao: "Removido pela IA" }))])
                }
            } else if (action.type === "update_field") {
                const val = action.field === "valor" ? parseFloat(action.newValue) : action.newValue
                const fi = newFound.findIndex(r => r.cpf === action.cpf && r.sheet === action.sheet)
                if (fi !== -1) { (newFound[fi] as any)[action.field] = val; count++ }
                const mi = newMissing.findIndex(r => r.cpf === action.cpf && r.sheet === action.sheet)
                if (mi !== -1) { (newMissing[mi] as any)[action.field] = val; count++ }
            }
        }

        // Recalculate sheetSummary
        const sheetMap = new Map<string, { count: number; total: number }>()
        const all = [...newFound, ...newMissing, ...newExtras.map(r => ({ ...r, cpf: r.cpfCnpj }))]
        all.forEach(r => {
            const entry = sheetMap.get(r.sheet) || { count: 0, total: 0 }
            entry.count++; entry.total += (r as any).valor || 0
            sheetMap.set(r.sheet, entry)
        })
        const newSheetSummary = Array.from(sheetMap.entries()).map(([sheet, data]) => ({ sheet, ...data }))

        const newTotal = all.reduce((s: number, r: any) => s + (r.valor || 0), 0)
        setResult({ ...result, found: newFound, extras: newExtras, total: newTotal, sheetSummary: newSheetSummary })
        setMissing(newMissing)
        return count
    }

    async function handleAiSend() {
        const command = aiInput.trim()
        if (!command || !result) return
        setAiInput("")
        setAiMessages(prev => [...prev, { role: "user", text: command }])
        setIsAiAnalyzing(true)
        try {
            const res = await fetch("/api/folha/ai-analyze", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    found: result.found,
                    missing,
                    extras: result.extras || [],
                    sheetSummary: result.sheetSummary,
                    mes,
                    ano,
                    unidade: unidadeLabel,
                    command,
                    history: aiMessages.slice(-6),
                }),
            })
            const data = await res.json()
            if (!res.ok) throw new Error(data.error ?? "Erro no comando")
            const actionsCount = applyAiActions(data.actions || [])
            setAiMessages(prev => [...prev, { role: "assistant", text: data.message || "Pronto.", actionsCount }])
            setTimeout(() => aiChatEndRef.current?.scrollIntoView({ behavior: "smooth" }), 50)
        } catch (err: any) {
            setAiMessages(prev => [...prev, { role: "assistant", text: `Erro: ${err.message}` }])
        } finally {
            setIsAiAnalyzing(false)
        }
    }

    async function openHistory() {
        setIsHistoryOpen(true); setIsLoadingHistory(true)
        try {
            setHistory(await listPayrollAnalyses())
        } catch (err: any) {
            alert("Erro ao carregar histórico: " + err.message)
        } finally { setIsLoadingHistory(false) }
    }

    const filteredHistory = useMemo(() => {
        let items = history
        if (historyFilterUnit) {
            // Build a set containing the unit itself and ALL its descendants
            const ids = new Set<string>([historyFilterUnit])
            const addDesc = (pid: string) => {
                departments.filter(d => d.parentId === pid).forEach(d => {
                    ids.add(d.id)
                    addDesc(d.id)
                })
            }
            addDesc(historyFilterUnit)
            items = items.filter(h => h.departmentId != null && ids.has(h.departmentId))
        }
        if (historySearchQuery) {
            const q = historySearchQuery.toLowerCase().trim()
            items = items.filter(h => {
                const name = ((h.data as any)?.nome || "").toLowerCase()
                return name.includes(q)
            })
        }
        if (historyFilterMonth) {
            items = items.filter(h => String(h.month).padStart(2, "0") === historyFilterMonth)
        }
        if (historyFilterYear) {
            items = items.filter(h => String(h.year) === historyFilterYear)
        }
        return items
    }, [history, historyFilterUnit, historySearchQuery, historyFilterMonth, historyFilterYear, departments])

    async function loadAnalysis(id: string) {
        setIsLoadingHistory(true)
        try {
            const data = await getPayrollAnalysis(id)
            if (data) {
                const ad = data.data as any
                const deptId = data.departmentId ?? ""
                setAnalysisId(data.id); setMes(String(data.month).padStart(2, "0")); setAno(String(data.year)); setUnidade(deptId)
                setUnidadePrincipal(rootUnitId(deptId))
                setFolhaNome(ad.nome || "")
                setResult({
                    found: ad.found || [],
                    missing: ad.missing || [],
                    extras: ad.extras || [],
                    total: Number(data.total),
                    sheetSummary: ad.sheetSummary || []
                })
                setMissing(ad.missing || [])
                setExcludedRows(ad.excluded || [])
                setSelectedSheet(null); setViewFilter("GERAL")
                setSelectedNfId(null) // evita marcar a NF de outra folha ao salvar
                setFile(null); setDebugInfo(null); setColumnHints({}) // evita reanalisar a planilha anterior sobre esta folha
                setPhase("result"); setIsHistoryOpen(false)
            }
        } catch (err: any) { alert("Erro ao carregar: " + err.message) }
        finally { setIsLoadingHistory(false) }
    }

    async function handleDeleteAnalysis(id: string) {
        if (!confirm("Deseja excluir este fechamento?")) return
        try {
            await deletePayrollAnalysis(id)
            setHistory(h => h.filter(x => x.id !== id))
            setSelectedHistoryIds(prev => { const s = new Set(prev); s.delete(id); return s })
        } catch (err: any) { alert("Erro ao excluir: " + err.message) }
    }

    function toggleHistorySelection(id: string) {
        setSelectedHistoryIds(prev => {
            const s = new Set(prev)
            s.has(id) ? s.delete(id) : s.add(id)
            return s
        })
    }

    async function handleMergeExport() {
        if (selectedHistoryIds.size < 2) return
        setIsMergeExporting(true)
        try {
            const ExcelJS = (await import("exceljs")).default
            const wb = new ExcelJS.Workbook()
            wb.creator = "PepaCorp"
            wb.created = new Date()

            const HEADER_FILL = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FF1E3A5F" } }
            const HEADER_FONT = { bold: true, size: 11, color: { argb: "FFFFFFFF" } }
            const TOTAL_FILL = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFD9D9D9" } }

            function styleHeaderRow(ws: any, colCount: number) {
                const row = ws.getRow(1)
                row.font = HEADER_FONT
                row.fill = HEADER_FILL
                row.alignment = { vertical: "middle", horizontal: "center" }
                row.height = 20
                ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: colCount } }
            }

            // Coleta dados de todos os fechamentos selecionados
            const pagRows: any[] = []
            const exclRows: any[] = []

            for (const item of history.filter(h => selectedHistoryIds.has(h.id))) {
                const ad = item.data as any
                const mesLabel = MESES.find((m: any) => m.value === String(item.month).padStart(2, "0"))?.label || item.month
                const origem = `${ad?.nome || "GERAL"} — ${mesLabel}/${item.year} (${item.department?.name || "Geral"})`

                // Pagamentos: found + missing
                for (const r of [...(ad?.found || []), ...(ad?.missing || [])]) {
                    pagRows.push({
                        origem,
                        nome: r.nome || "",
                        cpf: fmtCpf(r.cpf || ""),
                        status: r.status === "found" ? "Cadastrado" : "Não cadastrado",
                        banco: r.bankName || "—",
                        agencia: r.bankAgency || "—",
                        conta: r.bankAccount || "—",
                        pix: r.pix || "—",
                        valor: Number(r.valor) || 0,
                    })
                }

                // Excluídos: excluded + extras (sem CPF)
                for (const r of [...(ad?.excluded || []), ...(ad?.extras || [])]) {
                    exclRows.push({
                        origem,
                        nome: r.nome || "",
                        cpf: fmtCpf((r.cpf || r.cpfCnpj || "")),
                        aba: r.sheet || "—",
                        motivo: (r as any).observacao || "Sem CPF identificado",
                        valor: Number(r.valor) || 0,
                    })
                }
            }

            // Aba 1 — Pagamentos
            const wsPag = wb.addWorksheet("Pagamentos")
            wsPag.columns = [
                { header: "Origem (Fechamento)", key: "origem",  width: 44 },
                { header: "Nome",                key: "nome",    width: 40 },
                { header: "CPF",                 key: "cpf",     width: 18 },
                { header: "Status",              key: "status",  width: 18 },
                { header: "Banco",               key: "banco",   width: 22 },
                { header: "Agência",             key: "agencia", width: 14 },
                { header: "Conta",               key: "conta",   width: 18 },
                { header: "PIX",                 key: "pix",     width: 28 },
                { header: "Valor Líquido",       key: "valor",   width: 18 },
            ]
            pagRows.forEach(r => wsPag.addRow(r))
            const totalPag = pagRows.reduce((s, r) => s + r.valor, 0)
            wsPag.addRow({ origem: "TOTAL", nome: "", cpf: "", status: "", banco: "", agencia: "", conta: "", pix: "", valor: totalPag })
            styleHeaderRow(wsPag, 9)
            wsPag.getRow(wsPag.rowCount).font = { bold: true }
            wsPag.getRow(wsPag.rowCount).fill = TOTAL_FILL
            wsPag.getColumn("valor").numFmt = '"R$"#,##0.00'

            // Aba 2 — Excluídos
            const wsExcl = wb.addWorksheet("Excluídos da Folha")
            wsExcl.columns = [
                { header: "Origem (Fechamento)",    key: "origem", width: 44 },
                { header: "Nome",                   key: "nome",   width: 40 },
                { header: "CPF",                    key: "cpf",    width: 18 },
                { header: "Aba Origem",             key: "aba",    width: 18 },
                { header: "Motivo / Observação",    key: "motivo", width: 48 },
                { header: "Valor",                  key: "valor",  width: 18 },
            ]
            exclRows.forEach(r => wsExcl.addRow(r))
            if (exclRows.length === 0) wsExcl.addRow({ origem: "Nenhum registro excluído nos fechamentos selecionados." })
            styleHeaderRow(wsExcl, 6)
            wsExcl.getColumn("valor").numFmt = '"R$"#,##0.00'

            // Download
            const buf = await wb.xlsx.writeBuffer()
            const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
            const url = URL.createObjectURL(blob)
            const a = document.createElement("a")
            a.href = url
            a.download = `fechamentos-mesclados-${new Date().toISOString().slice(0, 10)}.xlsx`
            a.click()
            URL.revokeObjectURL(url)
        } catch (err: any) {
            alert("Erro ao exportar: " + err.message)
        } finally {
            setIsMergeExporting(false)
        }
    }

    async function handleCpfSearch() {
        if (!manualForm.cpf || manualForm.cpf.length < 11) return
        setIsSearchingCpf(true)
        try {
            const emp = await getEmployeeByCpf(manualForm.cpf)
            if (emp) setManualForm(f => ({ ...f, nome: emp.name, id: emp.id, telefone: emp.phone || "", cargo: emp.position || "", bankName: emp.bankName || "", bankAgency: emp.bankAgency || "", bankAccount: emp.bankAccount || "", pix: emp.pixKey || "" }))
            else { setManualForm(f => ({ ...f, id: "" })); alert("Funcionário não encontrado.") }
        } finally { setIsSearchingCpf(false) }
    }

    function addManualEmployee() {
        if (!manualForm.nome || !manualForm.cpf || !manualForm.valor || !manualForm.sheet) { alert("Preencha todos os campos"); return }
        const val = parseFloat(manualForm.valor.replace(",", ".")) || 0
        if (manualForm.id) {
            const newRow: FoundRow = { id: manualForm.id, nome: manualForm.nome, cpf: manualForm.cpf.replace(/\D/g, ""), valor: val, sheet: manualForm.sheet, telefone: manualForm.telefone || undefined, cargo: manualForm.cargo || undefined, bankName: manualForm.bankName || undefined, bankAgency: manualForm.bankAgency || undefined, bankAccount: manualForm.bankAccount || undefined, pix: manualForm.pix || undefined }
            if (result) { const r = { ...result }; r.found = [...r.found, newRow]; r.total += val; updateSheetSummary(r, manualForm.sheet, val); setResult(r) }
        } else {
            const newRow: MissingRow = { nome: manualForm.nome, cpf: manualForm.cpf.replace(/\D/g, ""), valor: val, sheet: manualForm.sheet, telefone: manualForm.telefone || undefined, bankName: manualForm.bankName || undefined, bankAgency: manualForm.bankAgency || undefined, bankAccount: manualForm.bankAccount || undefined, pix: manualForm.pix || undefined }
            setMissing(prev => [...prev, newRow])
            if (result) { const r = { ...result }; r.missing = [...r.missing, newRow]; r.total += val; updateSheetSummary(r, manualForm.sheet, val); setResult(r) }
        }
        setManualForm({ nome: "", cpf: "", valor: "", sheet: manualForm.sheet, id: "", telefone: "", cargo: "", bankName: "", bankAgency: "", bankAccount: "", pix: "" }); setIsAddingEmp(false)
    }

    function addManualExtra() {
        if (!extraForm.nome || !extraForm.cpfCnpj || !extraForm.valor || !extraForm.sheet) { alert("Preencha todos os campos"); return }
        const val = parseFloat(extraForm.valor.replace(",", ".")) || 0
        const newRow: ExtraRow = { nome: extraForm.nome, cpfCnpj: extraForm.cpfCnpj, valor: val, sheet: extraForm.sheet, cargo: extraForm.cargo || undefined, pix: extraForm.pix || undefined }
        if (result) { const r = { ...result }; r.extras = [...(r.extras || []), newRow]; r.total += val; updateSheetSummary(r, extraForm.sheet, val); setResult(r) }
        setExtraForm({ nome: "", cpfCnpj: "", valor: "", sheet: extraForm.sheet, cargo: "", pix: "" }); setIsAddingExtra(false)
    }

    function updateSheetSummary(res: AnalysisResult, sheet: string, val: number) {
        const i = res.sheetSummary.findIndex(s => s.sheet === sheet)
        if (i !== -1) { res.sheetSummary[i].count += 1; res.sheetSummary[i].total += val }
        else res.sheetSummary.push({ sheet, count: 1, total: val })
    }

    function addManualSheet() {
        if (!newSheetName) return
        if (result?.sheetSummary.some(s => s.sheet === newSheetName)) { alert("Esta aba já existe"); return }
        if (result) setResult({ ...result, sheetSummary: [...result.sheetSummary, { sheet: newSheetName, count: 0, total: 0 }] })
        setNewSheetName(""); setIsAddingSheet(false)
    }

    async function handleExportExcel() {
        if (!result) return

        // ── Exportação específica Banco Mentore ───────────────────────────────
        if (viewFilter === "MENTORE") {
            const aoa: any[][] = [["Nome do empregado", "CPF", "Valor"]]
            filteredRows.forEach(r => {
                const rawCpf = (r.cpf || "").replace(/\D/g, "")
                const formattedValor = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(r.valor)
                aoa.push([r.nome, rawCpf, formattedValor])
            })
            const ws = XLSX.utils.aoa_to_sheet(aoa)
            ws["!cols"] = [{ wch: 45 }, { wch: 20 }, { wch: 15 }]
            const wb = XLSX.utils.book_new()
            XLSX.utils.book_append_sheet(wb, ws, "Mentore")
            XLSX.writeFile(wb, `folha-mentore-${mes}-${ano}.xlsx`)
            return
        }

        // ── Exportação específica Banco do Brasil (mantém xlsx simples) ───────
        if (viewFilter === "BANCO DO BRASIL") {
            const aoa: any[][] = [["CPF", "Agência com DV", "Conta com DV", "Valor"]]
            filteredRows.forEach(r => {
                const cpfBB = r.cpf.length === 11 ? r.cpf.substring(0, 9) + "-" + r.cpf.substring(9) : r.cpf
                aoa.push([cpfBB, r.bankAgency || "", (r.bankAccount || "").replace(/\./g, ""), r.valor.toFixed(2).replace(".", ",")])
            })
            const ws = XLSX.utils.aoa_to_sheet(aoa)
            ws["!cols"] = [{ wch: 20 }, { wch: 15 }, { wch: 15 }, { wch: 15 }]
            const wb = XLSX.utils.book_new()
            XLSX.utils.book_append_sheet(wb, ws, "Banco do Brasil")
            XLSX.writeFile(wb, `folha-bb-${mes}-${ano}.xlsx`)
            return
        }

        // ── ExcelJS: cabeçalho amarelo + negrito + autofilter ─────────────────
        const ExcelJS = (await import("exceljs")).default
        const wb = new ExcelJS.Workbook()
        wb.creator = "PepaCorp"
        wb.created = new Date()

        const HEADER_FILL: ExcelJSTypes.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFFF00" } }
        const HEADER_FONT: Partial<ExcelJSTypes.Font> = { bold: true, size: 11 }
        const TOTAL_FILL: ExcelJSTypes.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFD9D9D9" } }
        const TOTAL_FONT: Partial<ExcelJSTypes.Font> = { bold: true }

        function styleHeaderRow(ws: ExcelJSTypes.Worksheet, colCount: number) {
            const row = ws.getRow(1)
            row.font = HEADER_FONT
            row.fill = HEADER_FILL
            row.alignment = { vertical: "middle", horizontal: "center" }
            row.height = 18
            // AutoFilter across all header columns
            ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: colCount } }
        }

        function styleTotalRow(ws: ExcelJSTypes.Worksheet) {
            const row = ws.getRow(ws.rowCount)
            row.font = TOTAL_FONT
            row.fill = TOTAL_FILL
        }

        // ── Abas de dados ─────────────────────────────────────────────────────
        // Ordenação específica para planilha: CPF inválido/duplicados → divergência de nome → extras → cadastrados → demais
        const exportPriority = (r: AnalyzedRow): number => {
            const isDup =
                duplicateCpfSet.has(`${r.sheet}::${r.cpf}`) ||
                crossAbaDuplicateSet.has(r.cpf) ||
                duplicateNomeSet.has((r.nome || "").toLowerCase().trim())
            
            const isPerfectMatch = 
                r.status === "found" && 
                !((r as FoundRow).nameMismatch || (r as FoundRow).valueMismatch || (r as any).isInvalidCpf || isDup)

            if (isPerfectMatch) return 0
            if (r.status === "found" && (r as FoundRow).nameMismatch) return 1
            if (r.status === "found" && (r as FoundRow).valueMismatch) return 2
            if ((r as any).isInvalidCpf || isDup) return 3
            if (r.status === "extra") return 4
            if (r.status === "missing") return 5
            return 6
        }
        const allExportRows = viewFilter === "EXCLUIDOS" ? [] :
            viewFilter === "NOVOS" ? [...sortedResultRows].filter(r =>
                (r.status === "missing" &&
                    !r.isInvalidCpf &&
                    !duplicateCpfSet.has(`${r.sheet}::${r.cpf}`) &&
                    !crossAbaDuplicateSet.has(r.cpf)) ||
                (r.status === "found" && newlyRegisteredCpfs.has(r.cpf))
            ) :
            [...sortedResultRows].sort((a, b) => {
                const pa = exportPriority(a), pb = exportPriority(b)
                if (pa !== pb) return pa - pb
                return a.nome.localeCompare(b.nome)
            })
        const sheetNames = Array.from(new Set(allExportRows.map(r => r.sheet))).sort()

        const usedNames = new Set<string>()
        for (const sheetName of sheetNames) {
            const rowsInSheet = allExportRows.filter(r => r.sheet === sheetName)
            if (rowsInSheet.length === 0) continue

            const totalInSheet = rowsInSheet.reduce((acc, r) => acc + r.valor, 0)

            let baseName = (sheetName || "Geral").substring(0, 31).replace(/[\[\]?*/\\:]/g, "")
            let finalName = baseName
            let counter = 1
            while (usedNames.has(finalName)) {
                const suffix = ` (${counter})`
                finalName = baseName.substring(0, 31 - suffix.length) + suffix
                counter++
            }
            usedNames.add(finalName)

            const ws = wb.addWorksheet(finalName)
            ws.columns = [
                { header: "Nome",           key: "nome",    width: 42 },
                { header: "CPF",            key: "cpf",     width: 18 },
                { header: "Status",         key: "status",  width: 18 },
                { header: "Banco",          key: "banco",   width: 24 },
                { header: "Agência",        key: "agencia", width: 14 },
                { header: "Conta",          key: "conta",   width: 18 },
                { header: "PIX",            key: "pix",     width: 30 },
                { header: "Salário Líquido",key: "valor",   width: 18 },
                { header: "Aba Origem",     key: "aba",     width: 18 },
            ]

            rowsInSheet.forEach(r => {
                ws.addRow({
                    nome:   r.nome,
                    cpf:    fmtCpf(r.cpf),
                    status: r.status === "found" ? "Cadastrado" : r.status === "missing" ? "Não cadastrado" : "Sem CPF",
                    banco:  r.bankName  || "—",
                    agencia:r.bankAgency|| "—",
                    conta:  r.bankAccount|| "—",
                    pix:    r.pix       || "—",
                    valor:  r.valor,
                    aba:    r.sheet,
                })
            })

            ws.addRow({ nome: "TOTAL", cpf: "", status: "", banco: "", agencia: "", conta: "", pix: "", valor: totalInSheet, aba: "" })

            styleHeaderRow(ws, 9)
            styleTotalRow(ws)

            // Formata coluna Salário Líquido como moeda
            ws.getColumn("valor").numFmt = '"R$"#,##0.00'
        }

        // ── Aba "Motivo" ──────────────────────────────────────────────────────
        if (excludedRows.length > 0) {
            const wsMotivo = wb.addWorksheet("Motivo")
            wsMotivo.columns = [
                { header: "Nome",               key: "nome",    width: 42 },
                { header: "CPF",                key: "cpf",     width: 18 },
                { header: "Aba Origem",         key: "aba",     width: 18 },
                { header: "Salário Líquido",    key: "valor",   width: 18 },
                { header: "Motivo / Observação",key: "motivo",  width: 52 },
            ]

            excludedRows.forEach(r => {
                wsMotivo.addRow({
                    nome:   r.nome,
                    cpf:    fmtCpf(r.cpf),
                    aba:    r.sheet,
                    valor:  r.valor,
                    motivo: (r as ExcludedRow).observacao || "Sem motivo informado",
                })
            })

            const totalExcluido = excludedRows.reduce((acc, r) => acc + r.valor, 0)
            wsMotivo.addRow({ nome: "TOTAL EXCLUÍDO", cpf: "", aba: "", valor: totalExcluido, motivo: "" })

            styleHeaderRow(wsMotivo, 5)
            styleTotalRow(wsMotivo)
            wsMotivo.getColumn("valor").numFmt = '"R$"#,##0.00'
        }

        // Gera e faz download
        const buffer = await wb.xlsx.writeBuffer()
        const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
        const url = URL.createObjectURL(blob)
        const a = document.createElement("a")
        a.href = url
        a.download = `folha-analisada-${mes}-${ano}.xlsx`
        a.click()
        URL.revokeObjectURL(url)
    }

    const resultRows: AnalyzedRow[] = result
        ? [
            ...result.found.map(r => ({ ...r, status: "found" as const })),
            ...activeMissing.map(r => ({ ...r, status: "missing" as const })),
            ...(result.extras || []).map(r => ({ ...r, cpf: r.cpfCnpj, status: "extra" as const })),
        ].filter(r => !excludedRows.some(ex => ex.cpf === r.cpf && ex.sheet === r.sheet && ex.nome === r.nome)) : []

    const { duplicateCpfSet, crossAbaDuplicateSet, duplicateNomeSet } = useMemo(() => {
        const counts = new Map<string, number>()
        const sheetsMap = new Map<string, Set<string>>()
        const nomeCounts = new Map<string, number>()
        
        resultRows.forEach(r => {
            const nKey = (r.nome || "").toLowerCase().trim()
            if (nKey) nomeCounts.set(nKey, (nomeCounts.get(nKey) ?? 0) + 1)

            if (!r.cpf || r.cpf === "—") return
            const key = `${r.sheet}::${r.cpf}`
            counts.set(key, (counts.get(key) ?? 0) + 1)
            if (!sheetsMap.has(r.cpf)) sheetsMap.set(r.cpf, new Set())
            sheetsMap.get(r.cpf)!.add(r.sheet)
        })

        const dupCpf = new Set<string>()
        const crossDup = new Set<string>()
        const dupNome = new Set<string>()

        counts.forEach((count, key) => { if (count > 1) dupCpf.add(key) })
        sheetsMap.forEach((sheets, cpf) => { if (sheets.size > 1) crossDup.add(cpf) })
        nomeCounts.forEach((count, name) => { if (count > 1) dupNome.add(name) })

        return { duplicateCpfSet: dupCpf, crossAbaDuplicateSet: crossDup, duplicateNomeSet: dupNome }
    }, [resultRows])

    // Menor número = mais acima na lista. Erros críticos sempre no topo.
    const rowPriority = useCallback((r: AnalyzedRow): number => {
        const isDuplicate =
            duplicateCpfSet.has(`${r.sheet}::${r.cpf}`) ||
            crossAbaDuplicateSet.has(r.cpf) ||
            duplicateNomeSet.has((r.nome || "").toLowerCase().trim())

        if ((r as any).isInvalidCpf) return 0                              // CPF inválido → topo absoluto
        if (isDuplicate) return 1                                           // duplicatas
        if (r.status === "extra") return 2                                  // sem CPF no sistema
        if (r.status === "found" && (r as FoundRow).nameMismatch) return 3  // divergência de nome
        if (r.status === "found" && (r as FoundRow).valueMismatch) return 4 // divergência de valor
        if (r.status === "missing") return 5                                // não cadastrado
        if ((r as any).isMissingBank) return 6                              // banco ausente (aviso, não erro)
        return 7                                                             // cadastrado sem pendências → base
    }, [duplicateCpfSet, crossAbaDuplicateSet, duplicateNomeSet])

    const sortedResultRows = useMemo(() => {
        return [...resultRows].sort((a, b) => {
            const pa = rowPriority(a)
            const pb = rowPriority(b)
            if (pa !== pb) return pa - pb
            return a.nome.localeCompare(b.nome)
        })
    }, [resultRows, rowPriority])

    const filteredRows = useMemo(() => {
        const sortFn = (a: AnalyzedRow, b: AnalyzedRow) => {
            const pa = rowPriority(a), pb = rowPriority(b)
            if (pa !== pb) return pa - pb
            return a.nome.localeCompare(b.nome)
        }

        let base = viewFilter === "EXCLUIDOS" ? [...excludedRows].sort(sortFn) : sortedResultRows
        
        if (viewFilter === "BANCO") {
            base = sortedResultRows.filter(r => r.bankName && r.bankName !== "—")
        } else if (viewFilter === "NAO_IDENTIFICADO") {
            base = sortedResultRows.filter(r => normalizeBankName(r.bankName) === "Não identificado")
        } else if (viewFilter === "CAIXA") {
            base = sortedResultRows.filter(r => (r.bankName || "").toUpperCase().startsWith("CAIXA"))
        } else if (viewFilter === "NOVOS") {
            // Inclui: ainda não cadastrados válidos + recém-cadastrados nesta sessão
            base = sortedResultRows.filter(r =>
                (r.status === "missing" &&
                    !r.isInvalidCpf &&
                    !duplicateCpfSet.has(`${r.sheet}::${r.cpf}`) &&
                    !crossAbaDuplicateSet.has(r.cpf)) ||
                (r.status === "found" && newlyRegisteredCpfs.has(r.cpf))
            )
        } else if (viewFilter !== "GERAL" && viewFilter !== "EXCLUIDOS") {
            base = sortedResultRows.filter(r => (r.bankName || "").toUpperCase() === viewFilter)
        }

        return selectedSheet ? base.filter(r => r.sheet === selectedSheet) : base
    }, [viewFilter, sortedResultRows, excludedRows, selectedSheet, duplicateCpfSet, crossAbaDuplicateSet, duplicateNomeSet, newlyRegisteredCpfs])

    const missingBankCount = resultRows.filter(r => (r as any).isMissingBank && !ignoredBankCpfs.includes(r.cpf)).length
    const invalidCpfCount = resultRows.filter(r => (r as any).isInvalidCpf).length
    const nameMismatchCount = resultRows.filter(r => r.status === "found" && (r as FoundRow).nameMismatch).length
    const valMismatchCount = resultRows.filter(r => r.status === "found" && (r as FoundRow).valueMismatch).length
    const duplicateCpfCount = resultRows.filter(r => duplicateCpfSet.has(`${r.sheet}::${r.cpf}`)).length
    const crossAbaDuplicateCount = resultRows.filter(r => crossAbaDuplicateSet.has(r.cpf)).length

    const errKey = (tab: string, r: { sheet: string; cpf?: string | null; nome?: string }) =>
        `${tab}::${r.sheet}::${(r.cpf || r.nome || "").toUpperCase().trim()}`

    const errorGroups = useMemo(() => {
        if (!result) return { unregistered: [], invalidCpfs: [], nameMismatches: [], valueMismatches: [], duplicates: [], extras: [], missingBanks: [] }

        const unregistered = activeMissing
            .filter(r =>
                !r.isInvalidCpf &&
                !duplicateCpfSet.has(`${r.sheet}::${r.cpf}`) &&
                !crossAbaDuplicateSet.has(r.cpf)
            )
            .map(r => ({ ...r, status: "missing" as const, errorType: "unregistered" as const, isIgnored: ignoredErrorKeys.has(errKey("unregistered", r)) }))

        const invalidCpfs = resultRows.filter(r => (r as any).isInvalidCpf).map(r => ({
            ...r, errorType: "invalidCpf" as const, isIgnored: ignoredErrorKeys.has(errKey("invalidCpfs", r))
        } as any))

        const nameMismatches = resultRows.filter(r => r.status === "found" && (r as FoundRow).nameMismatch).map(r => ({
            ...r, status: "found" as const, errorType: "nameMismatch" as const, isIgnored: ignoredErrorKeys.has(errKey("nameMismatches", r))
        } as any))

        const valueMismatches = resultRows.filter(r => r.status === "found" && (r as FoundRow).valueMismatch).map(r => ({
            ...r, status: "found" as const, errorType: "valueMismatch" as const, isIgnored: ignoredErrorKeys.has(errKey("valueMismatches", r))
        } as any))

        const missingBanks = resultRows.filter(r => (r as any).isMissingBank).map(r => ({
            ...r,
            isIgnoredBank: ignoredBankCpfs.includes(r.cpf),
            errorType: "missingBank" as const
        } as any))

        // Group duplicates by CPF or Name
        const duplicates = resultRows.filter(r =>
            duplicateCpfSet.has(`${r.sheet}::${r.cpf}`) ||
            crossAbaDuplicateSet.has(r.cpf) ||
            duplicateNomeSet.has(((r as any).nome || "").toLowerCase().trim())
        ).map(r => ({ ...r, errorType: "duplicate" as const, isIgnored: ignoredErrorKeys.has(errKey("duplicates", r)) } as any))

        const extras = resultRows.filter(r => r.status === "extra").map(r => ({
            ...r, status: "extra" as const, cpf: (r as any).cpf || "", errorType: "extra" as const, isIgnored: ignoredErrorKeys.has(errKey("extras", r))
        } as any))

        return { unregistered, invalidCpfs, nameMismatches, valueMismatches, duplicates, extras, missingBanks }
    }, [result, resultRows, activeMissing, duplicateCpfSet, crossAbaDuplicateSet, duplicateNomeSet, ignoredBankCpfs, ignoredErrorKeys])

    // Banco ausente não é erro bloqueante — tratado como aviso separado
    // Itens com isIgnored=true também não contam como pendência
    const totalDiversions = useMemo(() => {
        if (!result) return 0
        const active = (arr: any[]) => arr.filter(r => !r.isIgnored).length
        return active(errorGroups.unregistered) +
               active(errorGroups.invalidCpfs) +
               active(errorGroups.nameMismatches) +
               active(errorGroups.valueMismatches) +
               active(errorGroups.duplicates) +
               active(errorGroups.extras)
    }, [errorGroups])

    // Erros que bloqueiam o cadastro: CPF inválido, duplicatas e extras sem CPF (não ignorados)
    const nonRegistrationBlockingErrors = useMemo(() =>
        errorGroups.invalidCpfs.filter(r => !r.isIgnored).length +
        errorGroups.duplicates.filter(r => !r.isIgnored).length +
        errorGroups.extras.filter(r => !r.isIgnored).length,
    [errorGroups])

    const [activeErrorTab, setActiveErrorTab] = useState<"unregistered" | "invalidCpfs" | "duplicates" | "nameMismatches" | "extras" | "missingBanks">("unregistered")

    const showResults = phase === "result" || phase === "pending"

    const bankSummary = useMemo(() => {
        if (!result) return []
        const counts: Record<string, { count: number; total: number }> = {}
        resultRows.forEach(r => {
            const bank = normalizeBankName(r.bankName)
            if (!counts[bank]) counts[bank] = { count: 0, total: 0 }
            counts[bank].count++
            counts[bank].total += r.valor
        })
        return Object.entries(counts).map(([bank, data]) => ({ bank, ...data })).sort((a, b) => b.total - a.total)
    }, [result, resultRows])

    // ─────────────────────────────────────────────────────────────────────────
    // RENDER
    // ─────────────────────────────────────────────────────────────────────────
    return (
        <div className="space-y-5">
            {/* Header */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                    <h1 className="text-lg font-semibold tracking-tight text-slate-900">Folha de pagamento</h1>
                    <p className="truncate text-sm text-slate-500">
                        {unidadeLabel
                            ? `${toTitleCase(unidadeLabel)}${mesLabel ? ` · ${mesLabel} de ${ano}` : ""}`
                            : "Importe a planilha, confira as pendências e feche a folha."}
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    <Button
                        variant="ghost" size="sm"
                        onClick={async () => {
                            if (!confirm("Isso irá DESATIVAR todos os funcionários e resetar o status de pagamento para 'pendente'. Eles serão reativados automaticamente ao lançar a nova folha. Deseja continuar?")) return
                            const res = await resetMonthlyStatus()
                            if (res.success) {
                                alert("Sistema resetado para o novo mês.")
                                reset()
                            }
                        }}
                        className="text-red-600 hover:bg-red-50 hover:text-red-700"
                    >
                        <RotateCcw /> Resetar mês
                    </Button>
                    <Button variant="outline" size="sm" onClick={openHistory}><Archive /> Histórico</Button>
                    {showResults && (
                        <Button variant="outline" size="sm" onClick={reset}><Plus /> Nova análise</Button>
                    )}
                </div>
            </div>

            {/* Error banner */}
            {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm">
                    <div className="flex items-center gap-2 font-semibold text-red-700">
                        <AlertTriangle className="h-4 w-4 shrink-0" /> {error}
                    </div>
                    {debugInfo && debugInfo.length > 0 && (
                        <div className="mt-3 space-y-2">
                            <p className="text-xs font-semibold uppercase tracking-wide text-red-500">Estrutura detectada:</p>
                            {debugInfo.map((s, i) => (
                                <div key={i} className="rounded-lg border border-red-200 bg-white p-3">
                                    <p className="text-xs font-semibold text-slate-700">Aba: <span className="text-blue-700">{s.sheet}</span> — {s.totalRows} linha(s)</p>
                                    <p className="mt-1 text-xs text-slate-500">Colunas: <span className="font-mono text-slate-700">{s.headers.join(" · ")}</span></p>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {/* Dados da folha */}
            <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
                    <FormField label="Unidade" className="lg:col-span-2">
                        <SelectField label="Unidade" value={unidadePrincipal}
                            onChange={val => { setUnidadePrincipal(val); setUnidade(val) }}
                            options={[{ value: "", label: "Selecione..." }, ...principalTree.map((r: any) => ({ value: r.id, label: toTitleCase(r.name) }))]}
                        />
                    </FormField>
                    <FormField label="Mês">
                        <SelectField label="Mês" value={mes} onChange={setMes}
                            options={[{ value: "", label: "Selecione..." }, ...MESES]}
                        />
                    </FormField>
                    <FormField label="Ano">
                        <SelectField label="Ano" value={ano} onChange={setAno}
                            options={ANOS.map(a => ({ value: String(a), label: String(a) }))}
                        />
                    </FormField>
                    <FormField label="Nota fiscal (opcional)" className="sm:col-span-2">
                        <SelectField label="Nota fiscal" value={selectedNfId ?? ""} onChange={handleSelectNf}
                            options={[
                                { value: "", label: nfs.length === 0 ? "Nenhuma nota cadastrada" : "Nenhuma" },
                                ...nfs.map(nf => ({
                                    value: nf.id,
                                    label: `#${nf.numero} — ${nf.emitente.split(" - ")[0].trim()} (${nf.status === "APROVADA" || nf.status === "ANALISADA" ? "Paga" : "Pendente"})`,
                                })),
                            ]}
                        />
                    </FormField>
                    {/* Sub-unidade (aparece só quando a principal tem subunidades) */}
                    {unidadePrincipal && subUnitList.length > 0 && (
                        <FormField label="Subunidade" className="sm:col-span-2 lg:col-span-6">
                            <SelectField label="Subunidade" value={unidade !== unidadePrincipal ? unidade : ""}
                                onChange={val => setUnidade(val || unidadePrincipal)}
                                options={[
                                    { value: "", label: "Toda a unidade" },
                                    ...subUnitList.map((sub: any) => ({ value: sub.id, label: `${"\u00a0\u00a0\u00a0".repeat(sub.depth)}${sub.name.toUpperCase()}` })),
                                ]}
                            />
                        </FormField>
                    )}
                </div>

                <input
                    ref={inputRef} type="file" accept=".xlsx,.xls,.csv" className="hidden"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = "" }}
                />
                <div className="flex flex-col gap-2 sm:flex-row">
                    {!file ? (
                        <button
                            type="button"
                            onClick={() => inputRef.current?.click()}
                            onDrop={onDrop}
                            onDragOver={(e) => { e.preventDefault(); setIsDragging(true) }}
                            onDragLeave={() => setIsDragging(false)}
                            className={cn(
                                "flex w-full min-w-0 items-center justify-center gap-2 rounded-lg border border-dashed sm:flex-1 px-3 text-sm text-slate-600 transition-colors",
                                showResults ? "h-10" : "h-20",
                                isDragging ? "border-blue-500 bg-blue-50" : "border-slate-300 bg-slate-50 hover:border-blue-400 hover:bg-blue-50/50"
                            )}
                        >
                            <FileUp className="h-4 w-4 shrink-0 text-blue-600" />
                            <span>Arraste a planilha ou <span className="font-medium text-blue-600">escolha um arquivo</span></span>
                            <span className="hidden text-xs text-slate-400 md:inline">.xlsx, .xls ou .csv</span>
                        </button>
                    ) : (
                        <div className="flex h-10 w-full min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 sm:flex-1">
                            <FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-600" />
                            <span className="truncate text-sm font-medium text-slate-900">{file.name}</span>
                            <span className="shrink-0 text-xs text-slate-500">{fmtFile(file.size)}</span>
                            <button type="button" aria-label="Remover arquivo" onClick={() => { setFile(null); setAnalysisId(null) }}
                                className="ml-auto shrink-0 rounded-md p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700">
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                    )}
                    <Button onClick={handleAnalyzeClick} disabled={!file || phase === "loading"} className={cn("sm:w-40", !file && !showResults ? "h-10 sm:h-20" : "h-10")}>
                        {phase === "loading" ? <><Loader2 className="animate-spin" /> Analisando...</> : "Analisar folha"}
                    </Button>
                </div>
            </section>

            {/* Resultado */}
            <section className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white">
                    {showResults && result && (
                        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
                            <div>
                                <p className="text-xl font-semibold tabular-nums tracking-tight text-slate-900">{fmtBRL(result.total)}</p>
                                <p className="text-xs text-slate-500">{resultRows.length} colaborador{resultRows.length !== 1 ? "es" : ""} na folha</p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                                <SelectField label="Visão" value={viewFilter} onChange={setViewFilter} className="w-48"
                                    options={[
                                        { value: "RESUMO", label: "Resumo" },
                                        { value: "GERAL", label: "Geral" },
                                        { value: "EXCLUIDOS", label: "Excluídos" },
                                        { value: "NOVOS", label: "Novos (Não cadastrados)" },
                                        { value: "BANCO", label: "Banco (Todos)" },
                                        { value: "NAO_IDENTIFICADO", label: "Banco não identificado" },
                                        { value: "MENTORE", label: "Mentore" },
                                        { value: "BANCO DO BRASIL", label: "Banco do Brasil" },
                                        { value: "CAIXA", label: "Caixa" },
                                        { value: "BRADESCO", label: "Bradesco" },
                                    ]}
                                />
                                {debugInfo && debugInfo.length > 0 && (
                                    <Button variant="outline"
                                        onClick={() => {
                                            // Pre-populate draft with current detected values
                                            const draft: ColumnHints = {}
                                            for (const s of debugInfo) {
                                                draft[s.sheet] = {
                                                    nome:     columnHints[s.sheet]?.nome     ?? s.detected.nome     ?? "",
                                                    valor:    columnHints[s.sheet]?.valor    ?? s.detected.valor    ?? "",
                                                    cpf:      columnHints[s.sheet]?.cpf      ?? s.detected.cpf      ?? "",
                                                    telefone: columnHints[s.sheet]?.telefone ?? s.detected.telefone ?? "",
                                                    cargo:    columnHints[s.sheet]?.cargo    ?? s.detected.cargo    ?? "",
                                                    banco:    columnHints[s.sheet]?.banco    ?? s.detected.banco    ?? "",
                                                    agencia:  columnHints[s.sheet]?.agencia  ?? s.detected.agencia  ?? "",
                                                    conta:    columnHints[s.sheet]?.conta    ?? s.detected.conta    ?? "",
                                                    pix:      columnHints[s.sheet]?.pix      ?? s.detected.pix      ?? "",
                                                }
                                            }
                                            setCorrectionDraft(draft)
                                            setIsColumnCorrectionOpen(true)
                                        }}
                                    >
                                        <Edit /> Corrigir colunas
                                    </Button>
                                )}
                                <Button variant="outline" onClick={() => setIsAiOpen(true)}><Sparkles /> IA</Button>
                                <Button variant="outline" onClick={handleExportExcel}><Download /> Exportar</Button>
                            </div>
                        </div>
                    )}

                    {/* Filtro por aba */}
                    {showResults && result && result.sheetSummary.length > 0 && (
                        <div className="flex gap-1.5 overflow-x-auto border-b border-slate-200 px-4 py-2.5">
                            {[{ sheet: null as string | null, count: resultRows.length, total: result.total }, ...result.sheetSummary].map(s => {
                                const active = selectedSheet === s.sheet
                                return (
                                    <button
                                        key={s.sheet ?? "__todas__"}
                                        type="button"
                                        aria-pressed={active}
                                        title={s.sheet ?? undefined}
                                        onClick={() => setSelectedSheet(active ? null : s.sheet)}
                                        className={cn(
                                            "shrink-0 rounded-lg border px-3 py-1.5 text-left transition-colors",
                                            active ? "border-blue-600 bg-blue-50" : "border-slate-200 hover:bg-slate-50"
                                        )}
                                    >
                                        <span className={cn("block max-w-[180px] truncate text-[13px] font-medium", active ? "text-blue-700" : "text-slate-900")}>
                                            {s.sheet ?? "Todas as abas"}
                                        </span>
                                        <span className="block text-xs tabular-nums text-slate-500">{s.count} · {fmtBRL(s.total)}</span>
                                    </button>
                                )
                            })}
                        </div>
                    )}

                    {/* Resumo por banco */}
                    {showResults && bankSummary.length > 0 && (
                        <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-slate-200 px-4 py-2 text-xs text-slate-500">
                            {bankSummary.map(s => (
                                <span key={s.bank}>{s.bank} <span className="font-medium tabular-nums text-slate-900">{s.count}</span></span>
                            ))}
                        </div>
                    )}

                    {phase === "loading" && (
                        <div role="status" className="flex flex-col items-center justify-center gap-3 py-16 text-center">
                            <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
                            <div>
                                <p className="text-sm font-medium text-slate-900">Analisando a folha</p>
                                <p className="mt-0.5 text-[13px] text-slate-500">Validando CPFs, valores e dados bancários.</p>
                            </div>
                        </div>
                    )}

                    {(phase === "form" || phase === "confirm") && (
                        <div className="flex flex-col items-center justify-center gap-1 py-16 text-center">
                            <FileSpreadsheet className="mb-1 h-6 w-6 text-slate-300" />
                            <p className="text-sm font-medium text-slate-700">Nenhuma planilha analisada</p>
                            <p className="text-[13px] text-slate-500">O resultado aparece aqui depois da análise. Para reabrir uma folha, use o Histórico.</p>
                        </div>
                    )}

                    {/* ─── Smart status banner ─── */}
                    {showResults && result && (() => {
                        // ESTADO 1 — Sem nenhuma pendência → pronto para fechar
                        if (totalDiversions === 0) return (
                            <StatusBanner tone="success" title="Nenhuma pendência"
                                description={`${result.found.length} colaboradores conferidos. A folha pode ser fechada.`}>
                                <Button size="sm" onClick={handleSaveClosing} disabled={isSaving} className="bg-emerald-600 hover:bg-emerald-700">
                                    {isSaving ? <Loader2 className="animate-spin" /> : <CheckCircle2 />} Fechar folha
                                </Button>
                            </StatusBanner>
                        )

                        const avisos = [
                            nameMismatchCount > 0 && `${nameMismatchCount} com nome divergente`,
                            valMismatchCount > 0 && `${valMismatchCount} com valor divergente`,
                            missingBankCount > 0 && `${missingBankCount} sem dados bancários`,
                        ].filter(Boolean).join(", ")

                        // ESTADO 2 — Só faltam cadastros (erros bloqueantes zerados) → cadastrar e fechar
                        if (nonRegistrationBlockingErrors === 0 && activeMissing.length > 0) return (
                            <StatusBanner tone="info"
                                title={`${activeMissing.length} funcionário${activeMissing.length !== 1 ? "s" : ""} aguardando cadastro`}
                                description={`Os demais erros foram revisados.${avisos ? ` Apenas avisos: ${avisos}.` : ""}`}>
                                {missingBankCount > 0 && (
                                    <Button variant="outline" size="sm" onClick={() => { setActiveErrorTab("missingBanks"); setIsErrorCorrectionOpen(true) }}>
                                        <Building2 /> Corrigir bancos
                                    </Button>
                                )}
                                <Button size="sm" onClick={handleRegisterAll} disabled={registering}>
                                    {registering ? <Loader2 className="animate-spin" /> : <UserPlus />} Cadastrar funcionários
                                </Button>
                            </StatusBanner>
                        )

                        // ESTADO 3 — Erros bloqueantes presentes → aviso âmbar
                        const pendencias = [
                            errorGroups.unregistered.length > 0 && `${errorGroups.unregistered.length} não cadastrado(s)`,
                            invalidCpfCount > 0 && `${invalidCpfCount} CPF(s) inválido(s)`,
                            nameMismatchCount > 0 && `${nameMismatchCount} divergência(s) de nome`,
                            valMismatchCount > 0 && `${valMismatchCount} divergência(s) de valor`,
                            duplicateCpfCount > 0 && `${duplicateCpfCount} CPF(s) duplicado(s) na mesma aba`,
                            crossAbaDuplicateCount > 0 && `${crossAbaDuplicateCount} CPF(s) duplicado(s) entre abas`,
                            result.extras.length > 0 && `${result.extras.length} sem CPF identificado`,
                        ].filter(Boolean).join(" · ")
                        return (
                            <>
                                <StatusBanner tone="warning" title={`${totalDiversions} pendência${totalDiversions !== 1 ? "s" : ""} para revisar`} description={pendencias}>
                                    <Button variant="ghost" size="sm" onClick={handleIgnoreAndContinue} disabled={registering}>Ignorar e continuar</Button>
                                    <Button variant="outline" size="sm" onClick={() => setShowSaveModal(true)} disabled={isSaving || registering}>
                                        <Save /> Salvar com erros
                                    </Button>
                                    <Button size="sm" onClick={() => {
                                                const tabs = [
                                                    { id: "unregistered", count: errorGroups.unregistered.length },
                                                    { id: "invalidCpfs", count: invalidCpfCount },
                                                    { id: "duplicates", count: errorGroups.duplicates.length },
                                                    { id: "nameMismatches", count: nameMismatchCount },
                                                    { id: "extras", count: result?.extras?.length || 0 },
                                                ] as const
                                                const first = tabs.find(t => t.count > 0)
                                                if (first) setActiveErrorTab(first.id)
                                                setIsErrorCorrectionOpen(true)
                                            }} disabled={registering}>
                                        <Edit /> Corrigir erros
                                    </Button>
                                </StatusBanner>

                                {/* Aviso separado de dados bancários — não é erro bloqueante */}
                                {missingBankCount > 0 && (
                                    <StatusBanner tone="info"
                                        title={`${missingBankCount} colaborador${missingBankCount !== 1 ? "es" : ""} sem conta bancária nem PIX`}
                                        description="Isso não impede o fechamento.">
                                        <Button variant="ghost" size="sm"
                                            onClick={() => setIgnoredBankCpfs(resultRows.filter(r => (r as any).isMissingBank).map(r => r.cpf))}>
                                            Ignorar todos
                                        </Button>
                                        <Button variant="outline" size="sm" onClick={() => { setActiveErrorTab("missingBanks"); setIsErrorCorrectionOpen(true) }}>
                                            <Building2 /> Atualizar bancos
                                        </Button>
                                    </StatusBanner>
                                )}
                            </>
                        )
                    })()}

                    {/* ─── RESUMO view ─── */}
                    {showResults && result && viewFilter === "RESUMO" && (() => {
                        const totalFolha = result.total
                        const totalExcluido = excludedRows.reduce((acc, r) => acc + r.valor, 0)
                        const totalGeral = totalFolha + totalExcluido
                        return (
                            <div className="space-y-4 p-4 animate-in fade-in duration-200">
                                {/* Totalizadores */}
                                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                                        <p className="text-[11px] font-medium text-emerald-600 mb-1">Total da folha</p>
                                        <p className="text-2xl font-black text-emerald-800">{fmtBRL(totalFolha)}</p>
                                        <p className="text-[11px] text-emerald-600 mt-1">{result.found.length + activeMissing.length} colaborador{result.found.length + activeMissing.length !== 1 ? "es" : ""}</p>
                                    </div>
                                    <div className="rounded-xl border border-red-200 bg-red-50 p-4">
                                        <p className="text-[11px] font-medium text-red-500 mb-1">Total excluído</p>
                                        <p className="text-2xl font-black text-red-700">{fmtBRL(totalExcluido)}</p>
                                        <p className="text-[11px] text-red-500 mt-1">{excludedRows.length} registro{excludedRows.length !== 1 ? "s" : ""} removido{excludedRows.length !== 1 ? "s" : ""}</p>
                                    </div>
                                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                                        <p className="text-[11px] font-medium text-slate-500 mb-1">Total geral (bruto)</p>
                                        <p className="text-2xl font-black text-slate-800">{fmtBRL(totalGeral)}</p>
                                        <p className="text-[11px] text-slate-400 mt-1">Folha + excluídos</p>
                                    </div>
                                </div>

                                {/* Lista de excluídos */}
                                {excludedRows.length > 0 ? (
                                    <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                                        <div className="flex items-center justify-between px-4 py-2 bg-slate-50 border-b border-slate-100">
                                            <p className="text-[11px] font-medium text-slate-500">Registros Excluídos</p>
                                            <span className="text-[11px] font-bold text-slate-400">{excludedRows.length} itens</span>
                                        </div>
                                        <table className="w-full text-sm">
                                            <thead>
                                                <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-slate-400 border-b border-slate-100">
                                                    <th className="px-4 py-2">Nome</th>
                                                    <th className="px-4 py-2">CPF</th>
                                                    <th className="px-4 py-2">Motivo</th>
                                                    <th className="px-4 py-2 text-right">Valor</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-slate-100">
                                                {excludedRows.map((r, i) => (
                                                    <tr key={i} className="hover:bg-slate-50 transition-colors">
                                                        <td className="px-4 py-2">
                                                            <p className="font-semibold text-slate-800 text-xs">{r.nome}</p>
                                                            <p className="text-[11px] text-slate-400 tabular-nums">{r.sheet}</p>
                                                        </td>
                                                        <td className="px-4 py-2 tabular-nums text-[11px] text-slate-500">{fmtCpf(r.cpf)}</td>
                                                        <td className="px-4 py-2 max-w-[220px]">
                                                            <span className="text-[11px] text-amber-700 bg-amber-50 border border-amber-100 rounded px-2 py-0.5 block truncate">
                                                                {r.observacao || "—"}
                                                            </span>
                                                        </td>
                                                        <td className="px-4 py-2 text-right font-bold text-red-600 text-xs">{fmtBRL(r.valor)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                            <tfoot>
                                                <tr className="border-t-2 border-slate-200 bg-slate-50">
                                                    <td colSpan={3} className="px-4 py-2 text-xs font-medium text-slate-600">Total Excluído</td>
                                                    <td className="px-4 py-3 text-right font-black text-red-700 text-sm">{fmtBRL(totalExcluido)}</td>
                                                </tr>
                                            </tfoot>
                                        </table>
                                    </div>
                                ) : (
                                    <div className="rounded-xl border border-slate-200 bg-white p-8 text-center">
                                        <CheckCircle2 className="h-8 w-8 text-emerald-400 mx-auto mb-2 opacity-50" />
                                        <p className="text-sm font-semibold text-slate-500">Nenhum registro foi excluído nesta análise.</p>
                                    </div>
                                )}
                            </div>
                        )
                    })()}

                    {/* Results table */}
                    {showResults && result && viewFilter !== "RESUMO" && (
                        <>
                            <div className="mt-3 max-h-[70vh] overflow-auto border-t border-slate-200">
                                <table className="w-full text-sm">
                                    <thead className="sticky top-0 z-10">
                                        <tr className="border-b bg-slate-50 text-left text-xs text-slate-500 [&>th]:font-medium">
                                            <th className="px-4 py-2">Colaborador</th>
                                            <th className="px-4 py-2">Aba</th>
                                            {viewFilter === "EXCLUIDOS"
                                                ? <th className="px-4 py-2 text-amber-600">Observação / Motivo</th>
                                                : <><th className="px-4 py-2">Dados bancários</th>
                                                    <th className="px-4 py-2 ">PIX</th></>
                                            }
                                            <th className="px-4 py-2 text-right">Valor líquido</th>
                                            <th className="px-4 py-2">Status</th>
                                            <th className="px-4 py-2 text-right">Ações</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                        {filteredRows.length === 0 && (
                                            <tr><td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">Nenhum colaborador nesta visão.</td></tr>
                                        )}
                                        {filteredRows.map((row, i) => {
                                            const isDupSameAba = duplicateCpfSet.has(`${row.sheet}::${row.cpf}`);
                                            const isDupCrossAba = !isDupSameAba && crossAbaDuplicateSet.has(row.cpf);
                                            const hasNameIssue = !!(row as any).isInvalidCpf || (row.status === "found" && (row as FoundRow).nameMismatch);
                                            const hasMissingBank = !!(row as any).isMissingBank && !ignoredBankCpfs.includes(row.cpf);
                                            const rowBg = isDupSameAba
                                                ? "bg-purple-50/70 hover:bg-purple-100/70"
                                                : isDupCrossAba
                                                    ? "bg-indigo-50/70 hover:bg-indigo-100/70"
                                                    : hasNameIssue
                                                        ? "bg-amber-50/70 hover:bg-amber-100/70"
                                                        : hasMissingBank
                                                            ? "bg-orange-50/60 hover:bg-orange-100/60"
                                                            : "hover:bg-slate-50";
                                            return (
                                                <tr key={i} className={`transition-colors ${rowBg}`}>
                                                <td className="px-4 py-2 max-w-[220px] min-w-[160px]">
                                                    <p className="font-medium text-slate-900 truncate" title={row.nome}>{row.nome}</p>
                                                    <div className="flex items-center gap-1.5 mt-0.5">
                                                        <p className={`text-[11px] tabular-nums ${isDupSameAba ? "text-purple-500" : isDupCrossAba ? "text-indigo-500" : "text-slate-400"}`}>{fmtCpf(row.cpf)}</p>
                                                        {(row as any).isInvalidCpf && (
                                                            <span className="text-[11px] font-bold text-red-500 uppercase tracking-tighter">Inválido</span>
                                                        )}
                                                    </div>
                                                    {row.status === "found" && (row as FoundRow).nameMismatch && (
                                                        <p className="text-[11px] text-slate-400 italic mt-0.5 truncate">Sist: {(row as FoundRow).dbName}</p>
                                                    )}
                                                    <div className="flex flex-wrap gap-1 mt-1.5">
                                                        {row.status === "found" && (row as FoundRow).nameMismatch && (
                                                            <Badge variant="outline" className="h-5 px-1.5 border-amber-200 bg-amber-50 text-amber-700 text-[11px] gap-0.5">
                                                                <AlertCircle className="h-2.5 w-2.5" /> Div. Nome
                                                            </Badge>
                                                        )}
                                                        {isDupSameAba && (
                                                            <Badge variant="outline" className="h-5 px-1.5 border-purple-200 bg-purple-50 text-purple-700 text-[11px] gap-0.5">
                                                                <AlertCircle className="h-2.5 w-2.5" /> Dup. aba
                                                            </Badge>
                                                        )}
                                                        {isDupCrossAba && (
                                                            <Badge variant="outline" className="h-5 px-1.5 border-indigo-200 bg-indigo-50 text-indigo-700 text-[11px] gap-0.5">
                                                                <AlertCircle className="h-2.5 w-2.5" /> Dup. outra
                                                            </Badge>
                                                        )}
                                                        {duplicateNomeSet.has(row.nome.toLowerCase().trim()) && (
                                                            <Badge variant="outline" className="h-5 px-1.5 border-teal-200 bg-teal-50 text-teal-700 text-[11px] gap-0.5">
                                                                <AlertCircle className="h-2.5 w-2.5" /> Div. Nome
                                                            </Badge>
                                                        )}
                                                        {row.status === "extra" && (
                                                            <Badge variant="outline" className="h-5 px-1.5 border-orange-200 bg-orange-50 text-orange-700 text-[11px] gap-0.5">
                                                                <AlertCircle className="h-2.5 w-2.5" /> Sem CPF
                                                            </Badge>
                                                        )}
                                                        {row.status === "missing" && (
                                                            <Badge variant="outline" className="h-5 px-1.5 border-amber-300 bg-amber-50 text-amber-700 text-[11px] gap-0.5">
                                                                <UserPlus className="h-2.5 w-2.5" /> Não cad.
                                                            </Badge>
                                                        )}
                                                        {row.status === "found" && newlyRegisteredCpfs.has(row.cpf) && (
                                                            <Badge variant="outline" className="h-5 px-1.5 border-emerald-300 bg-emerald-50 text-emerald-700 text-[11px] gap-0.5">
                                                                <CheckCircle2 className="h-2.5 w-2.5" /> Novo
                                                            </Badge>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className="px-4 py-2">
                                                    <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-600">
                                                        {row.sheet}
                                                    </span>
                                                </td>
                                                {viewFilter === "EXCLUIDOS" ? (
                                                    <td className="px-4 py-2 max-w-[280px]">
                                                        {(row as ExcludedRow).observacao ? (
                                                            <div className="flex items-start gap-1.5">
                                                                <AlertTriangle className="h-3.5 w-3.5 text-amber-500 shrink-0 mt-0.5" />
                                                                <span className="text-xs text-amber-800 font-medium bg-amber-50 border border-amber-200 rounded-md px-2 py-1 block leading-relaxed">
                                                                    {(row as ExcludedRow).observacao}
                                                                </span>
                                                            </div>
                                                        ) : (
                                                            <span className="text-slate-300 italic text-[11px]">Motivo não informado</span>
                                                        )}
                                                    </td>
                                                ) : (
                                                    <>
                                                        <td className="px-4 py-2 text-xs text-slate-500">
                                                            {(row.bankName || row.bankAgency || row.bankAccount) ? (
                                                                <div className="flex flex-col">
                                                                    <span className="font-medium text-slate-700">{row.bankName || "—"}</span>
                                                                    <span className="text-[11px]">Ag: {row.bankAgency || "—"} | Cc: {row.bankAccount || "—"}</span>
                                                                </div>
                                                            ) : (
                                                                <span className="text-slate-300 italic text-[11px]">Não informado</span>
                                                            )}
                                                        </td>
                                                        <td className="px-4 py-2">
                                                            {row.pix ? (
                                                                <span className="tabular-nums text-[11px] text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded-md truncate max-w-[150px] block" title={row.pix}>
                                                                    {row.pix}
                                                                </span>
                                                            ) : (
                                                                <span className="text-slate-300 italic text-[11px]">Não inf.</span>
                                                            )}
                                                        </td>
                                                    </>
                                                )}
                                                <td className="whitespace-nowrap px-4 py-2 text-right font-medium tabular-nums text-slate-900">{fmtBRL(row.valor)}</td>
                                                <td className="px-4 py-2">
                                                    <div 
                                                        className={cn("", (hasMissingBank || row.status !== "found" || hasNameIssue || isDupSameAba || isDupCrossAba) ? "cursor-pointer" : "opacity-50")}
                                                        onClick={() => {
                                                            if (hasMissingBank) {
                                                                setActiveErrorTab("missingBanks")
                                                                setIsErrorCorrectionOpen(true)
                                                            } else if (hasNameIssue) {
                                                                setActiveErrorTab((row as any).isInvalidCpf ? "invalidCpfs" : "nameMismatches")
                                                                setIsErrorCorrectionOpen(true)
                                                            } else if (isDupSameAba || isDupCrossAba) {
                                                                setActiveErrorTab("duplicates")
                                                                setIsErrorCorrectionOpen(true)
                                                            } else if (row.status === "extra") {
                                                                setActiveErrorTab("extras")
                                                                setIsErrorCorrectionOpen(true)
                                                            } else if (row.status === "missing") {
                                                                // Open register all or just highlight errors
                                                                setIsErrorCorrectionOpen(true)
                                                            }
                                                        }}
                                                    >
                                                        {row.status === "found" && !hasMissingBank
                                                            ? <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                                                            : row.status === "found" && hasMissingBank
                                                                ? <span title="Dados bancários ausentes"><AlertTriangle className="h-4 w-4 text-orange-400" /></span>
                                                                : <AlertTriangle className="h-4 w-4 text-amber-400" />
                                                        }
                                                    </div>
                                                </td>
                                                <td className="px-4 py-2 text-right">
                                                    <div className="flex items-center justify-end gap-1">
                                                        {viewFilter === "EXCLUIDOS" ? (
                                                            <button
                                                                onClick={() => handleRestoreRow(row)}
                                                                className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50 transition-colors"
                                                                title="Restaurar Linha"
                                                            >
                                                                <RotateCcw className="h-3.5 w-3.5" />
                                                            </button>
                                                        ) : (
                                                            <>
                                                                {(isDupSameAba || isDupCrossAba) && (
                                                                    <button
                                                                        onClick={() => handleMergeDuplicates(row.cpf)}
                                                                        className="rounded-lg p-1.5 text-blue-600 hover:bg-blue-50 transition-colors"
                                                                        title="Mesclar por CPF"
                                                                    >
                                                                        <RotateCcw className="h-3.5 w-3.5" />
                                                                    </button>
                                                                )}
                                                                {duplicateNomeSet.has(row.nome.toLowerCase().trim()) && (
                                                                    <button
                                                                        onClick={() => handleMergeDuplicatesByName(row.nome)}
                                                                        className="rounded-lg p-1.5 text-teal-600 hover:bg-teal-50 transition-colors"
                                                                        title="Mesclar por Nome"
                                                                    >
                                                                        <Users className="h-3.5 w-3.5" />
                                                                    </button>
                                                                )}
                                                                <button
                                                                    onClick={() => handleDeleteRow(row)}
                                                                    className="rounded-lg p-1.5 text-red-500 hover:bg-red-50 transition-colors"
                                                                    title="Excluir Linha"
                                                                >
                                                                    <Trash2 className="h-3.5 w-3.5" />
                                                                </button>
                                                            </>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    )}
            </section>

            {/* ─── Exclude reason dialog ─── */}
            <Dialog open={!!pendingExclude} onOpenChange={(open) => { if (!open) setPendingExclude(null) }}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <Trash2 className="h-5 w-5 text-red-500" /> Excluir funcionário
                        </DialogTitle>
                    </DialogHeader>
                    <p className="text-sm text-slate-600">
                        Excluindo <strong>{pendingExclude?.row.nome}</strong>.<br />
                        Informe o motivo da exclusão para registro:
                    </p>
                    <Textarea
                        placeholder="Ex: Férias, afastamento, pagamento em duplicidade, rescisão..."
                        value={excludeReasonInput}
                        onChange={e => setExcludeReasonInput(e.target.value)}
                        className="resize-none h-24"
                        autoFocus
                    />
                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setPendingExclude(null)}>Cancelar</Button>
                        <Button
                            variant="destructive"
                            onClick={() => {
                                if (pendingExclude) {
                                    doExcludeRow(pendingExclude.row, excludeReasonInput.trim() || "Sem motivo informado")
                                    setPendingExclude(null)
                                }
                            }}
                        >
                            Confirmar exclusão
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ─── Column Correction dialog (post-analysis) ─── */}
            <Dialog open={isColumnCorrectionOpen} onOpenChange={setIsColumnCorrectionOpen}>
                <DialogContent className="max-w-2xl">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <Edit className="h-5 w-5 text-amber-500" /> Corrigir mapeamento de colunas
                        </DialogTitle>
                    </DialogHeader>
                    <p className="text-sm text-muted-foreground">
                        Selecione a coluna correta para cada campo ou escolha <strong>&quot;Não existe&quot;</strong> para remover o mapeamento.
                        A planilha será reanalisada ao confirmar.
                    </p>
                    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
                        {(debugInfo ?? []).map((sheetInfo) => {
                            const sheetDraft = correctionDraft[sheetInfo.sheet] ?? {}
                            const nonEmptyHeaders = sheetInfo.headers.filter(h => h.trim() !== "")
                            const FIELDS: { key: string; label: string; critical?: boolean }[] = [
                                { key: "nome",     label: "Nome do funcionário", critical: true },
                                { key: "valor",    label: "Valor / Salário",     critical: true },
                                { key: "cpf",      label: "CPF / Documento",     critical: true },
                                { key: "telefone", label: "Telefone" },
                                { key: "cargo",    label: "Cargo / Função" },
                                { key: "banco",    label: "Banco" },
                                { key: "agencia",  label: "Agência" },
                                { key: "conta",    label: "Conta" },
                                { key: "pix",      label: "Chave PIX" },
                            ]
                            return (
                                <div key={sheetInfo.sheet} className="rounded-lg border p-3 space-y-3">
                                    <div className="flex items-center justify-between gap-2">
                                        <p className="text-sm font-semibold flex items-center gap-1.5">
                                            <FileSpreadsheet className="h-3.5 w-3.5 text-blue-500" />
                                            Aba: <span className="text-blue-600">{sheetInfo.sheet}</span>
                                        </p>
                                        {(debugInfo ?? []).length > 1 && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    const sourceMapping = correctionDraft[sheetInfo.sheet] ?? {}
                                                    setCorrectionDraft(prev => {
                                                        const next = { ...prev }
                                                        for (const s of (debugInfo ?? [])) {
                                                            if (s.sheet === sheetInfo.sheet) continue
                                                            next[s.sheet] = { ...sourceMapping }
                                                        }
                                                        return next
                                                    })
                                                }}
                                                className="flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[10px] font-semibold text-blue-600 hover:bg-blue-100 transition-colors whitespace-nowrap"
                                            >
                                                <Copy className="h-3 w-3" /> Replicar para todas as abas
                                            </button>
                                        )}
                                    </div>
                                    <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                                        {FIELDS.map(({ key, label, critical }) => (
                                            <div key={key} className="space-y-0.5">
                                                <Label className="text-xs flex items-center gap-1">
                                                    {label}
                                                    {critical && <span className="text-red-400">*</span>}
                                                </Label>
                                                <Select
                                                    value={sheetDraft[key] ?? ""}
                                                    onValueChange={(val) => setCorrectionDraft(prev => ({
                                                        ...prev,
                                                        [sheetInfo.sheet]: { ...(prev[sheetInfo.sheet] ?? {}), [key]: val }
                                                    }))}
                                                >
                                                    <SelectTrigger className="h-8 text-xs">
                                                        <SelectValue placeholder="— não mapeado —" />
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        <SelectItem value="__none__" className="text-slate-400 italic">Não existe (remover)</SelectItem>
                                                        {nonEmptyHeaders.map(h => (
                                                            <SelectItem key={h} value={h}>{h}</SelectItem>
                                                        ))}
                                                    </SelectContent>
                                                </Select>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setIsColumnCorrectionOpen(false)}>Cancelar</Button>
                        <Button
                            className="bg-amber-500 hover:bg-amber-600 text-white"
                            onClick={() => {
                                const hints = { ...correctionDraft }
                                setColumnHints(hints)
                                setIsColumnCorrectionOpen(false)
                                confirmAndAnalyze(hints)
                            }}
                        >
                            Reanalisar com correções
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ─── Column Mapping dialog ─── */}
            <Dialog open={!!columnMappingSheets} onOpenChange={(open) => { if (!open) setColumnMappingSheets(null) }}>
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <AlertTriangle className="h-5 w-5 text-amber-500" /> Mapeamento de colunas necessário
                        </DialogTitle>
                    </DialogHeader>
                    <p className="text-sm text-muted-foreground">
                        Não foi possível identificar automaticamente as colunas de algumas abas. Selecione abaixo qual coluna corresponde a cada campo:
                    </p>
                    <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
                        {(columnMappingSheets ?? []).map((sheetInfo) => {
                            const sheetHints = columnHints[sheetInfo.sheet] ?? {}
                            const FIELD_LABELS: Record<string, string> = { nome: "Nome do funcionário", valor: "Valor / Salário", cpf: "CPF / Documento" }
                            return (
                                <div key={sheetInfo.sheet} className="rounded-lg border p-3 space-y-3">
                                    <p className="text-sm font-semibold">Aba: <span className="text-blue-600">{sheetInfo.sheet}</span></p>
                                    {sheetInfo.undetected.map(field => (
                                        <div key={field} className="space-y-1">
                                            <Label className="text-xs">{FIELD_LABELS[field] ?? field}</Label>
                                            <Select
                                                value={sheetHints[field] ?? ""}
                                                onValueChange={(val) => setColumnHints(prev => ({
                                                    ...prev,
                                                    [sheetInfo.sheet]: { ...(prev[sheetInfo.sheet] ?? {}), [field]: val }
                                                }))}
                                            >
                                                <SelectTrigger className="h-8 text-sm">
                                                    <SelectValue placeholder="Selecione a coluna..." />
                                                </SelectTrigger>
                                                <SelectContent>
                                                    {sheetInfo.availableHeaders.filter(h => h).map(h => (
                                                        <SelectItem key={h} value={h}>{h}</SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                    ))}
                                </div>
                            )
                        })}
                    </div>
                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setColumnMappingSheets(null)}>Cancelar</Button>
                        <Button
                            className="bg-blue-600 hover:bg-blue-700"
                            onClick={() => {
                                const hints = { ...columnHints }
                                setColumnMappingSheets(null)
                                confirmAndAnalyze(hints)
                            }}
                        >
                            Reanalisar com mapeamento
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ─── Confirmation modal ─── */}
            <Dialog open={phase === "confirm"} onOpenChange={(open) => { if (!open) setPhase("form") }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <ShieldCheck className="h-5 w-5 text-blue-500" /> Confirmar análise
                        </DialogTitle>
                    </DialogHeader>
                    <div className="space-y-3 py-2">
                        <div className="grid grid-cols-2 gap-3 text-sm">
                            <div className="rounded-lg bg-slate-50 border p-3">
                                <p className="text-xs text-slate-400 mb-1">Competência</p>
                                <p className="font-semibold text-slate-800">{mesLabel} / {ano}</p>
                            </div>
                            <div className="rounded-lg bg-slate-50 border p-3">
                                <p className="text-xs text-slate-400 mb-1">Unidade</p>
                                <p className="font-semibold text-slate-800">{unidadeLabel}</p>
                            </div>
                            <div className="col-span-2 rounded-lg bg-slate-50 border p-3">
                                <p className="text-xs text-slate-400 mb-1">Arquivo</p>
                                <p className="font-semibold text-slate-800 truncate">{file?.name}</p>
                            </div>
                        </div>
                    </div>
                    <DialogFooter className="gap-2">
                        <Button variant="outline" onClick={() => setPhase("form")}>Corrigir</Button>
                        <Button onClick={() => confirmAndAnalyze()} className="bg-blue-600 hover:bg-blue-700 gap-2">
                            Confirmar e analisar <ChevronRight className="h-4 w-4" />
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ─── Add Employee dialog ─── */}
            <Dialog open={isAddingEmp} onOpenChange={setIsAddingEmp}>
                <DialogContent>
                    <DialogHeader><DialogTitle>Adicionar Funcionário Manualmente</DialogTitle></DialogHeader>
                    <div className="space-y-4 py-4">
                        <div className="space-y-2">
                            <Label>Nome Completo</Label>
                            <Input placeholder="Nome do funcionário" value={manualForm.nome} onChange={e => setManualForm(f => ({ ...f, nome: e.target.value }))} />
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <Label>CPF</Label>
                                <div className="flex gap-2">
                                    <Input placeholder="000.000.000-00" value={manualForm.cpf} onChange={e => setManualForm(f => ({ ...f, cpf: e.target.value, id: "" }))} />
                                    <Button type="button" variant="outline" size="icon" onClick={handleCpfSearch} disabled={isSearchingCpf || manualForm.cpf.length < 11}>
                                        {isSearchingCpf ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4 text-blue-600" />}
                                    </Button>
                                </div>
                            </div>
                            <div className="space-y-2">
                                <Label>Valor (R$)</Label>
                                <Input placeholder="0,00" value={manualForm.valor} onChange={e => setManualForm(f => ({ ...f, valor: e.target.value }))} />
                            </div>
                            <div className="space-y-2">
                                <Label>Telefone (Opcional)</Label>
                                <Input placeholder="(00) 00000-0000" value={manualForm.telefone} onChange={e => setManualForm(f => ({ ...f, telefone: e.target.value }))} />
                            </div>
                            <div className="space-y-2">
                                <Label>Cargo (Opcional)</Label>
                                <Input placeholder="Ex: Vendedor" value={manualForm.cargo} onChange={e => setManualForm(f => ({ ...f, cargo: e.target.value }))} />
                            </div>
                            <div className="space-y-2">
                                <Label>Banco (Opcional)</Label>
                                <Input placeholder="Ex: Itaú" value={manualForm.bankName} onChange={e => setManualForm(f => ({ ...f, bankName: e.target.value }))} />
                            </div>
                            <div className="space-y-2">
                                <Label>Agência (Opcional)</Label>
                                <Input placeholder="0000" value={manualForm.bankAgency} onChange={e => setManualForm(f => ({ ...f, bankAgency: e.target.value }))} />
                            </div>
                            <div className="space-y-2">
                                <Label>Conta (Opcional)</Label>
                                <Input placeholder="00000-0" value={manualForm.bankAccount} onChange={e => setManualForm(f => ({ ...f, bankAccount: e.target.value }))} />
                            </div>
                            <div className="space-y-2">
                                <Label>PIX (Opcional)</Label>
                                <Input placeholder="Chave PIX" value={manualForm.pix} onChange={e => setManualForm(f => ({ ...f, pix: e.target.value }))} />
                            </div>
                        </div>
                        <div className="space-y-2">
                            <Label>Aba</Label>
                            <Select value={manualForm.sheet} onValueChange={v => setManualForm(f => ({ ...f, sheet: v }))}>
                                <SelectTrigger><SelectValue placeholder="Selecione a aba..." /></SelectTrigger>
                                <SelectContent>{result?.sheetSummary.map(s => <SelectItem key={s.sheet} value={s.sheet}>{s.sheet}</SelectItem>)}</SelectContent>
                            </Select>
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setIsAddingEmp(false)}>Cancelar</Button>
                        <Button onClick={addManualEmployee}>Acrescentar</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ─── Add Extra dialog ─── */}
            <Dialog open={isAddingExtra} onOpenChange={setIsAddingExtra}>
                <DialogContent>
                    <DialogHeader><DialogTitle>Adicionar Lançamento Extra</DialogTitle></DialogHeader>
                    <div className="space-y-4 py-4">
                        <div className="space-y-2">
                            <Label>Nome / Favorecido</Label>
                            <Input placeholder="Nome" value={extraForm.nome} onChange={e => setExtraForm(f => ({ ...f, nome: e.target.value }))} />
                        </div>
                        <div className="grid grid-cols-2 gap-4">
                            <div className="space-y-2">
                                <Label>CPF ou CNPJ</Label>
                                <Input placeholder="000.000.000-00" value={extraForm.cpfCnpj} onChange={e => setExtraForm(f => ({ ...f, cpfCnpj: e.target.value }))} />
                            </div>
                            <div className="space-y-2">
                                <Label>Valor (R$)</Label>
                                <Input placeholder="0,00" value={extraForm.valor} onChange={e => setExtraForm(f => ({ ...f, valor: e.target.value }))} />
                            </div>
                            <div className="space-y-2">
                                <Label>Cargo (Opcional)</Label>
                                <Input placeholder="Ex: Consultor" value={extraForm.cargo} onChange={e => setExtraForm(f => ({ ...f, cargo: e.target.value }))} />
                            </div>
                            <div className="space-y-2">
                                <Label>PIX (Opcional)</Label>
                                <Input placeholder="Chave PIX" value={extraForm.pix || ""} onChange={e => setExtraForm(f => ({ ...f, pix: e.target.value }))} />
                            </div>
                        </div>
                        <div className="space-y-2">
                            <Label>Aba</Label>
                            <Select value={extraForm.sheet} onValueChange={v => setExtraForm(f => ({ ...f, sheet: v }))}>
                                <SelectTrigger><SelectValue placeholder="Selecione a aba..." /></SelectTrigger>
                                <SelectContent>{result?.sheetSummary.map(s => <SelectItem key={s.sheet} value={s.sheet}>{s.sheet}</SelectItem>)}</SelectContent>
                            </Select>
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setIsAddingExtra(false)}>Cancelar</Button>
                        <Button onClick={addManualExtra}>Adicionar</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ─── Add Sheet dialog ─── */}
            <Dialog open={isAddingSheet} onOpenChange={setIsAddingSheet}>
                <DialogContent>
                    <DialogHeader><DialogTitle>Nova Aba</DialogTitle></DialogHeader>
                    <div className="py-4 space-y-2">
                        <Label>Nome da Aba</Label>
                        <Input placeholder="Ex: Administrativo" value={newSheetName} onChange={e => setNewSheetName(e.target.value)} />
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setIsAddingSheet(false)}>Cancelar</Button>
                        <Button onClick={addManualSheet}>Criar</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ─── AI Chat Widget ─── */}
            {isAiOpen && (
                <div className="fixed bottom-6 right-6 w-[440px] bg-white rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.15)] border border-slate-200 flex flex-col overflow-hidden z-[100] animate-in slide-in-from-bottom-5 duration-300">
                    <div className="px-5 py-4 border-b flex items-center justify-between bg-white">
                        <div className="flex items-center gap-3">
                            <div className="h-10 w-10 rounded-xl bg-purple-50 flex items-center justify-center">
                                <Sparkles className="h-5 w-5 text-purple-600" />
                            </div>
                            <div>
                                <h3 className="text-sm font-bold text-slate-800">Assistente de Folha (IA)</h3>
                                <p className="text-[10px] text-slate-400 mt-0.5 font-medium uppercase tracking-wider">Correções e Análise</p>
                            </div>
                        </div>
                        <button onClick={() => { setIsAiOpen(false); setAiMessages([]) }} className="h-8 w-8 rounded-full flex items-center justify-center text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors">
                            <X className="h-5 w-5" />
                        </button>
                    </div>

                    {/* Chat messages */}
                    <div className="flex-1 overflow-y-auto px-5 py-5 space-y-4 min-h-[350px] max-h-[480px] bg-slate-50/50">
                        {aiMessages.length === 0 && (
                            <div className="flex flex-col items-center justify-center h-full py-12 gap-3 text-slate-400">
                                <div className="h-16 w-16 rounded-3xl bg-white shadow-sm flex items-center justify-center border border-slate-100">
                                    <Sparkles className="h-8 w-8 text-purple-300" />
                                </div>
                                <div className="text-center">
                                    <p className="text-sm font-bold text-slate-600">Pronto para corrigir sua planilha</p>
                                    <p className="text-xs text-slate-400 max-w-[240px] mx-auto mt-1 leading-relaxed">
                                        Digite comandos como: Remova duplicados ou Mude o valor de João para 2500.
                                    </p>
                                </div>
                            </div>
                        )}
                        {aiMessages.map((msg, i) => (
                            <div key={i} className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}>
                                <div className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed shadow-sm ${
                                    msg.role === "user"
                                        ? "bg-purple-600 text-white rounded-br-sm"
                                        : "bg-white border border-slate-200 text-slate-700 rounded-bl-sm"
                                }`}>
                                    <p>{msg.text}</p>
                                    {msg.role === "assistant" && msg.actionsCount !== undefined && msg.actionsCount > 0 && (
                                        <div className="mt-2 pt-2 border-t border-slate-100 flex items-center gap-1.5 text-[10px] text-emerald-600 font-black uppercase tracking-wider">
                                            <ShieldCheck className="h-3 w-3" /> {msg.actionsCount} Alteração(ões) Aplicada(s)
                                        </div>
                                    )}
                                </div>
                            </div>
                        ))}
                        {isAiAnalyzing && (
                            <div className="flex justify-start">
                                <div className="bg-white border border-slate-200 rounded-2xl rounded-bl-sm px-4 py-3 shadow-sm flex items-center gap-2">
                                    <Loader2 className="h-4 w-4 animate-spin text-purple-500" />
                                    <span className="text-[11px] font-bold text-slate-400 uppercase tracking-widest">Processando...</span>
                                </div>
                            </div>
                        )}
                        <div ref={aiChatEndRef} />
                    </div>

                    {/* Input */}
                    <div className="px-5 py-4 border-t bg-white flex gap-2">
                        <textarea
                            placeholder="Descreva o que deseja corrigir..."
                            value={aiInput}
                            onChange={e => setAiInput(e.target.value)}
                            onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); handleAiSend() } }}
                            className="flex-1 min-h-[50px] max-h-[120px] resize-none text-sm border-slate-200 focus:border-purple-300 focus:ring-0 focus:outline-none rounded-xl p-3 bg-slate-50/50"
                            disabled={isAiAnalyzing}
                        />
                        <button
                            onClick={handleAiSend}
                            disabled={isAiAnalyzing || !aiInput.trim()}
                            className="self-end bg-purple-600 hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed shrink-0 h-12 w-12 rounded-xl flex items-center justify-center text-white shadow-lg shadow-purple-200 transition-all active:scale-95"
                        >
                            <Sparkles className="h-5 w-5" />
                        </button>
                    </div>
                </div>
            )}

            {/* ─── Save Modal ─── */}
            <Dialog open={showSaveModal} onOpenChange={v => { setShowSaveModal(v) }}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <Save className="h-5 w-5 text-emerald-600" />
                            Fechar Folha de Pagamento
                        </DialogTitle>
                    </DialogHeader>
                    <div className="py-2 space-y-4">
                        <div className="space-y-1.5">
                            <Label htmlFor="folha-nome" className="text-sm font-semibold text-slate-700">
                                Nome da Folha <span className="text-red-500">*</span>
                            </Label>
                            <Input
                                id="folha-nome"
                                placeholder="Ex: Folha Junho 2025 — Matriz"
                                value={folhaNome}
                                onChange={e => setFolhaNome(e.target.value)}
                                onKeyDown={e => {
                                    if (e.key === "Enter" && folhaNome.trim()) {
                                        setShowSaveModal(false)
                                        executeSaveClosing(folhaNome.trim())
                                    }
                                }}
                                autoFocus
                                className="text-sm"
                            />
                        </div>

                        {totalDiversions > 0 && (
                            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 flex items-start gap-2">
                                <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                                <div>
                                    <p className="text-xs font-bold text-amber-800">{totalDiversions} pendência{totalDiversions !== 1 ? "s" : ""} não resolvida{totalDiversions !== 1 ? "s" : ""}</p>
                                    <p className="text-[11px] text-amber-700 mt-0.5">A folha será salva com os erros. Você poderá retomar a correção pelo histórico.</p>
                                </div>
                            </div>
                        )}

                        {result && result.total === 0 && (
                            <div className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 flex items-start gap-2">
                                <Info className="h-4 w-4 text-blue-500 mt-0.5 shrink-0" />
                                <div>
                                    <p className="text-xs font-bold text-blue-800">Total zerado</p>
                                    <p className="text-[11px] text-blue-700 mt-0.5">Todos os colaboradores foram excluídos. A folha será salva assim mesmo.</p>
                                </div>
                            </div>
                        )}
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setShowSaveModal(false)} disabled={isSaving}>
                            Cancelar
                        </Button>
                        <Button
                            onClick={() => {
                                if (!folhaNome.trim()) { alert("Informe o nome da folha."); return }
                                setShowSaveModal(false)
                                executeSaveClosing(folhaNome.trim())
                            }}
                            disabled={isSaving || !folhaNome.trim()}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white"
                        >
                            {isSaving ? <Loader2 className="h-4 w-4 animate-spin mr-1.5" /> : <Save className="h-4 w-4 mr-1.5" />}
                            {totalDiversions > 0 ? "Salvar mesmo assim" : "Salvar Folha"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* ─── History dialog ─── */}
            <Dialog open={isHistoryOpen} onOpenChange={v => {
                setIsHistoryOpen(v)
                if (!v) {
                    setHistoryFilterUnit(null)
                    setHistorySearchQuery("")
                    setHistoryFilterMonth("")
                    setHistoryFilterYear("")
                }
            }}>
                <DialogContent size="lg" className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0">
                    <DialogHeader className="shrink-0 border-b border-slate-200 px-5 py-4 pr-12 text-left">
                        <DialogTitle className="text-base font-semibold tracking-tight text-slate-900">Histórico de fechamentos</DialogTitle>
                        <p className="text-[13px] text-slate-500">
                            {filteredHistory.length} fechamento{filteredHistory.length !== 1 ? "s" : ""}
                            {" · "}Total <span className="font-medium tabular-nums text-slate-900">{fmtBRL(filteredHistory.reduce((s, i) => s + Number(i.total), 0))}</span>
                        </p>
                    </DialogHeader>

                    {/* Filtros */}
                    <div className="grid shrink-0 grid-cols-2 gap-2 border-b border-slate-200 px-5 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_10rem_10rem_auto]">
                        <div className="relative col-span-2 md:col-span-1">
                            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                            <Input placeholder="Buscar pelo nome" aria-label="Buscar pelo nome" value={historySearchQuery}
                                onChange={e => setHistorySearchQuery(e.target.value)} className="pl-9" />
                        </div>
                        <SelectField label="Unidade" className="col-span-2 md:col-span-1" value={historyFilterUnit ?? ""} onChange={v => setHistoryFilterUnit(v || null)}
                            options={[{ value: "", label: "Todas as unidades" }, ...departments
                                .filter(d => !d.parentId || d.id === historyFilterUnit)
                                .map(d => ({ value: d.id, label: d.name }))]} />
                        <SelectField label="Mês" value={historyFilterMonth} onChange={setHistoryFilterMonth}
                            options={[{ value: "", label: "Todos os meses" }, ...MESES]} />
                        <SelectField label="Ano" value={historyFilterYear} onChange={setHistoryFilterYear}
                            options={[{ value: "", label: "Todos os anos" }, ...ANOS.map(a => ({ value: String(a), label: String(a) }))]} />
                        {(historySearchQuery || historyFilterUnit || historyFilterMonth || historyFilterYear) && (
                            <Button variant="ghost" className="col-span-2 md:col-span-1"
                                onClick={() => { setHistorySearchQuery(""); setHistoryFilterUnit(null); setHistoryFilterMonth(""); setHistoryFilterYear("") }}>
                                Limpar
                            </Button>
                        )}
                    </div>

                    {/* Conteúdo */}
                    <div className="min-h-[240px] flex-1 overflow-y-auto">
                        {isLoadingHistory ? (
                            <div role="status" className="flex flex-col items-center justify-center gap-2 py-16 text-slate-500">
                                <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
                                <p className="text-sm">Carregando...</p>
                            </div>
                        ) : filteredHistory.length === 0 ? (
                            <div className="flex flex-col items-center justify-center py-16 text-center">
                                <Archive className="mb-2 h-6 w-6 text-slate-300" />
                                <p className="text-sm font-medium text-slate-700">Nenhum fechamento encontrado</p>
                                {history.length > 0 && <p className="text-[13px] text-slate-500">Tente ajustar os filtros.</p>}
                            </div>
                        ) : (
                            <ul className="divide-y divide-slate-100">
                                {filteredHistory.map(item => {
                                    const isFechado = item.status === "FECHADO"
                                    const mesNome = MESES.find(m => m.value === String(item.month).padStart(2, "0"))?.label
                                    const isSelected = selectedHistoryIds.has(item.id)
                                    const nome = (item.data as any)?.nome || "Folha geral"
                                    return (
                                        <li key={item.id}
                                            onClick={() => toggleHistorySelection(item.id)}
                                            className={cn("flex cursor-pointer flex-wrap items-center gap-x-4 gap-y-2 px-5 py-2.5 transition-colors sm:flex-nowrap", isSelected ? "bg-blue-50" : "hover:bg-slate-50")}
                                        >
                                            <input type="checkbox" checked={isSelected} aria-label={`Selecionar ${nome}`}
                                                onClick={e => e.stopPropagation()} onChange={() => toggleHistorySelection(item.id)}
                                                className="h-4 w-4 shrink-0 accent-blue-600" />
                                            <div className="min-w-0 basis-[calc(100%-2rem)] sm:flex-1 sm:basis-0">
                                                <div className="flex items-center gap-2">
                                                    <p className="truncate text-sm font-medium text-slate-900" title={nome}>{nome}</p>
                                                    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", isFechado ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700")}>
                                                        {isFechado ? "Fechado" : "Aberto"}
                                                    </span>
                                                </div>
                                                <p className="truncate text-xs text-slate-500">
                                                    {mesNome} de {item.year} · {item.department?.name || "Todas as unidades"}
                                                    {item.totalEmployees != null && ` · ${item.totalEmployees} colaboradores`}
                                                </p>
                                            </div>
                                            <div className="shrink-0 pl-8 sm:pl-0 sm:text-right">
                                                <p className="text-sm font-medium tabular-nums text-slate-900">{fmtBRL(Number(item.total))}</p>
                                                <p className="text-xs tabular-nums text-slate-500">
                                                    {item.createdAt ? `Salvo em ${fmtDate(item.createdAt)}` : "—"}
                                                </p>
                                            </div>
                                            <div className="ml-auto flex shrink-0 items-center gap-1 sm:ml-0">
                                                <Button variant="outline" size="sm" onClick={e => { e.stopPropagation(); loadAnalysis(item.id) }}>Abrir</Button>
                                                <Button variant="ghost" size="icon-sm" title="Excluir" aria-label={`Excluir ${nome}`}
                                                    className="text-red-500 hover:bg-red-50 hover:text-red-700"
                                                    onClick={e => { e.stopPropagation(); handleDeleteAnalysis(item.id) }}>
                                                    <Trash2 />
                                                </Button>
                                            </div>
                                        </li>
                                    )
                                })}
                            </ul>
                        )}
                    </div>

                    {/* Rodapé: juntar folhas */}
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-3">
                        <p className="text-[13px] text-slate-500">
                            {selectedHistoryIds.size === 0
                                ? "Selecione duas ou mais folhas para exportar juntas."
                                : `${selectedHistoryIds.size} selecionada${selectedHistoryIds.size !== 1 ? "s" : ""}`}
                        </p>
                        <div className="flex gap-2">
                            {selectedHistoryIds.size > 0 && (
                                <Button variant="ghost" size="sm" onClick={() => setSelectedHistoryIds(new Set())}>Limpar seleção</Button>
                            )}
                            <Button size="sm" onClick={handleMergeExport} disabled={selectedHistoryIds.size < 2 || isMergeExporting}>
                                {isMergeExporting ? <Loader2 className="animate-spin" /> : <Download />} Juntar e exportar
                            </Button>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>

            {/* ─── Error Correction Dialog ─── */}
            <Dialog open={isErrorCorrectionOpen} onOpenChange={setIsErrorCorrectionOpen}>
                <DialogContent size="xl" className="p-0 h-[85vh] overflow-hidden bg-slate-50 border-none shadow-2xl block">
                    <div className="flex h-full w-full">
                        {/* Sidebar Tabs */}
                        <div className="w-64 bg-white border-r flex flex-col pt-6">
                            <DialogHeader className="px-6 mb-8 pt-0">
                                <DialogTitle className="text-lg font-bold text-slate-800">Correção de Erros</DialogTitle>
                                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-1">
                                    {totalDiversions} pendência{totalDiversions !== 1 ? "s" : ""}
                                    {errorGroups.missingBanks.length > 0 && ` · ${errorGroups.missingBanks.length} aviso(s) bancário(s)`}
                                </p>
                            </DialogHeader>
                            
                            <div className="flex-1 px-3 space-y-1">
                                {[
                                    { id: "unregistered", label: "Não Cadastrados", count: errorGroups.unregistered.length, icon: UserPlus, color: "text-amber-500" },
                                    { id: "invalidCpfs", label: "CPFs Inválidos", count: errorGroups.invalidCpfs.length, icon: ShieldCheck, color: "text-red-500" },
                                    { id: "duplicates", label: "Duplicidades", count: errorGroups.duplicates.length, icon: RotateCcw, color: "text-purple-500" },
                                    { id: "nameMismatches", label: "Divergência Nome", count: errorGroups.nameMismatches.length, icon: Info, color: "text-blue-500" },
                                    { id: "extras", label: "Sem CPF (Extras)", count: errorGroups.extras.length, icon: AlertCircle, color: "text-orange-500" },
                                    { id: "missingBanks", label: "Avisos Bancários", count: errorGroups.missingBanks.length, icon: Building2, color: "text-blue-400" },
                                ].map((tab) => (
                                    <button
                                        key={tab.id}
                                        onClick={() => setActiveErrorTab(tab.id as any)}
                                        disabled={tab.count === 0}
                                        className={cn(
                                            "w-full flex items-center justify-between px-3 py-2.5 rounded-xl transition-all group",
                                            activeErrorTab === tab.id ? "bg-blue-50 text-blue-700 shadow-sm" : "text-slate-500 hover:bg-slate-50",
                                            tab.count === 0 && "opacity-30 cursor-not-allowed"
                                        )}
                                    >
                                        <div className="flex items-center gap-3">
                                            <tab.icon className={cn("h-4 w-4", activeErrorTab === tab.id ? "text-blue-600" : tab.color)} />
                                            <span className="text-xs font-semibold">{tab.label}</span>
                                        </div>
                                        <span className={cn(
                                            "text-[10px] font-black px-1.5 py-0.5 rounded-full",
                                            activeErrorTab === tab.id ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-500"
                                        )}>{tab.count}</span>
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Content Area */}
                        <div className="flex-1 flex flex-col min-w-0 bg-slate-50">
                            <div className="px-8 py-6 bg-white border-b flex items-center justify-between">
                                <div>
                                    <h3 className="font-bold text-slate-800 text-lg">
                                        {activeErrorTab === "invalidCpfs" && "CPFs com formato ou dígitos inválidos"}
                                        {activeErrorTab === "duplicates" && "Registros duplicados detectados"}
                                        {activeErrorTab === "nameMismatches" && "Divergências entre planilha e sistema"}
                                        {activeErrorTab === "extras" && "Registros extras sem CPF identificado"}
                                        {activeErrorTab === "missingBanks" && "Avisos — falta de conta bancária e chave PIX (não bloqueante)"}
                                    </h3>
                                    <p className="text-xs text-slate-400 mt-1 font-medium">Selecione os registros para correção ou exclusão em massa.</p>
                                </div>
                                <button onClick={() => setIsErrorCorrectionOpen(false)} className="h-10 w-10 rounded-full hover:bg-slate-100 flex items-center justify-center transition-colors">
                                    <X className="h-5 w-5 text-slate-400" />
                                </button>
                            </div>

                            <div className="flex-1 overflow-y-auto px-8 py-6 space-y-4">
                                {/* Bulk Actions Header */}
                                <div className="flex items-center justify-between mb-4 bg-white p-3 rounded-xl border border-slate-200">
                                    <div className="flex items-center gap-3">
                                        <input
                                            type="checkbox"
                                            className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                                            checked={selectedErrorRows.length === errorGroups[activeErrorTab].length && errorGroups[activeErrorTab].length > 0}
                                            onChange={(e) => {
                                                if (e.target.checked) {
                                                    setSelectedErrorRows(errorGroups[activeErrorTab].map(r => `${r.sheet}::${r.cpf || (r as any).nome}`))
                                                } else {
                                                    setSelectedErrorRows([])
                                                }
                                            }}
                                        />
                                        <span className="text-[10px] font-black uppercase text-slate-400 tracking-widest">Selecionar todos os {errorGroups[activeErrorTab].length}</span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        {/* Ignorar todos (sem selecionar) */}
                                        {activeErrorTab !== "missingBanks" && errorGroups[activeErrorTab].filter((r: any) => !r.isIgnored).length > 0 && selectedErrorRows.length === 0 && (
                                            <button
                                                onClick={() => {
                                                    const keys = errorGroups[activeErrorTab]
                                                        .filter((r: any) => !r.isIgnored)
                                                        .map((r: any) => errKey(activeErrorTab, r))
                                                    setIgnoredErrorKeys(prev => new Set([...prev, ...keys]))
                                                }}
                                                className="flex items-center gap-1.5 bg-slate-100 text-slate-600 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider hover:bg-slate-200 transition-colors"
                                            >
                                                <X className="h-3 w-3" /> Ignorar todos
                                            </button>
                                        )}
                                        {/* Reconsiderar todos ignorados */}
                                        {activeErrorTab !== "missingBanks" && errorGroups[activeErrorTab].filter((r: any) => r.isIgnored).length > 0 && selectedErrorRows.length === 0 && (
                                            <button
                                                onClick={() => {
                                                    const keys = errorGroups[activeErrorTab]
                                                        .filter((r: any) => r.isIgnored)
                                                        .map((r: any) => errKey(activeErrorTab, r))
                                                    setIgnoredErrorKeys(prev => {
                                                        const next = new Set(prev)
                                                        keys.forEach((k: string) => next.delete(k))
                                                        return next
                                                    })
                                                }}
                                                className="flex items-center gap-1.5 bg-blue-50 text-blue-700 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider hover:bg-blue-100 transition-colors"
                                            >
                                                <RotateCcw className="h-3 w-3" /> Reconsiderar todos
                                            </button>
                                        )}
                                        {selectedErrorRows.length > 0 && (
                                            <>
                                                <button
                                                    onClick={() => {
                                                        const rows = errorGroups[activeErrorTab].filter(r => selectedErrorRows.includes(`${r.sheet}::${r.cpf || (r as any).nome}`))
                                                        const tabLabel: Record<string, string> = {
                                                            unregistered:   "Não cadastrado no sistema",
                                                            invalidCpfs:    "CPF inválido",
                                                            duplicates:     "Duplicidade de CPF na planilha",
                                                            nameMismatches: "Divergência de nome",
                                                            valueMismatches:"Divergência de valor",
                                                            extras:         "Sem CPF identificado",
                                                            missingBanks:   "Dados bancários ausentes",
                                                        }
                                                        const fallback = tabLabel[activeErrorTab] ?? "Remoção em lote"
                                                        if (confirm(`Remover ${rows.length} registros selecionados?\nMotivo: "${fallback}"`)) {
                                                            doExcludeRowsBatch(
                                                                rows as any[],
                                                                (row: any) => detectExcludeReason(row) || fallback,
                                                            )
                                                            setSelectedErrorRows([])
                                                        }
                                                    }}
                                                    className="flex items-center gap-1.5 bg-red-50 text-red-700 px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider hover:bg-red-100 transition-colors"
                                                >
                                                    <Trash2 className="h-3 w-3" /> Excluir ({selectedErrorRows.length})
                                                </button>


                                                {activeErrorTab === "duplicates" && (
                                                    <button
                                                        onClick={() => {
                                                            const rows = errorGroups.duplicates.filter(r => selectedErrorRows.includes(`${r.sheet}::${r.cpf}`))
                                                            const cpfs = Array.from(new Set(rows.map(r => r.cpf).filter(Boolean)))
                                                            if (confirm(`Mesclar e somar valores para ${cpfs.length} CPFs selecionados?`)) {
                                                                cpfs.forEach(cpf => handleMergeDuplicates(cpf!))
                                                                setSelectedErrorRows([])
                                                            }
                                                        }}
                                                        className="flex items-center gap-1.5 bg-purple-600 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider hover:bg-purple-700 transition-colors"
                                                    >
                                                        <RotateCcw className="h-3 w-3" /> Consolidar Selecionados
                                                    </button>
                                                )}

                                                {activeErrorTab === "missingBanks" && (
                                                    <button
                                                        onClick={() => {
                                                            const rows = errorGroups.missingBanks.filter(r => selectedErrorRows.includes(`${r.sheet}::${r.cpf || (r as any).nome}`))
                                                            const ids = rows.map(r => (r as FoundRow).id).filter(Boolean) as string[]
                                                            if (ids.length === 0) return
                                                            setBankUpdateSelectedIds(ids)
                                                            setBankUpdateTarget("SELECTED")
                                                            setBankUpdateForm({ bankName: "", bankAgency: "", bankAccount: "", pixKey: "" })
                                                            setIsBankUpdateOpen(true)
                                                        }}
                                                        className="flex items-center gap-1.5 bg-emerald-600 text-white px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-wider hover:bg-emerald-700 transition-colors"
                                                    >
                                                        <Building2 className="h-3 w-3" /> Corrigir Banco ({selectedErrorRows.length})
                                                    </button>
                                                )}
                                            </>
                                        )}
                                    </div>
                                </div>

                                <div className="space-y-2">
                                    {errorGroups[activeErrorTab].map((row, idx) => {
                                        const rowId = `${row.sheet}::${row.cpf || (row as any).nome}`
                                        const isSelected = selectedErrorRows.includes(rowId)
                                        
                                        // Configurações de estilo por tipo de aba
                                        const tabStyles: Record<string, { border: string, bg: string, text: string, icon: any }> = {
                                            unregistered: { border: "border-l-amber-500", bg: "bg-amber-50", text: "text-amber-700", icon: UserPlus },
                                            invalidCpfs: { border: "border-l-red-500", bg: "bg-red-50", text: "text-red-700", icon: ShieldCheck },
                                            duplicates: { border: "border-l-purple-500", bg: "bg-purple-50", text: "text-purple-700", icon: RotateCcw },
                                            nameMismatches: { border: "border-l-blue-500", bg: "bg-blue-50", text: "text-blue-700", icon: Info },
                                            valueMismatches: { border: "border-l-emerald-500", bg: "bg-emerald-50", text: "text-emerald-700", icon: Receipt },
                                            extras: { border: "border-l-orange-500", bg: "bg-orange-50", text: "text-orange-700", icon: AlertCircle },
                                            missingBanks: { border: "border-l-emerald-500", bg: "bg-emerald-50", text: "text-emerald-700", icon: Building2 },
                                        }
                                        const style = tabStyles[activeErrorTab] || tabStyles.unregistered

                                        return (
                                            <div
                                                key={idx}
                                                className={cn(
                                                    "flex items-center gap-4 p-4 rounded-xl border border-l-4 transition-all group relative",
                                                    (row as any).isIgnored
                                                        ? "bg-slate-50 border-slate-200 border-l-slate-300 opacity-60"
                                                        : cn("bg-white hover:shadow-md hover:translate-x-1", style.border, isSelected ? "border-blue-400 ring-4 ring-blue-50 bg-blue-50/30" : "border-slate-100 shadow-sm")
                                                )}
                                            >
                                                <div className="flex items-center gap-3">
                                                    <input 
                                                        type="checkbox" 
                                                        className="h-4 w-4 rounded-md border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                                                        checked={isSelected}
                                                        onChange={(e) => {
                                                            if (e.target.checked) setSelectedErrorRows(prev => [...prev, rowId])
                                                            else setSelectedErrorRows(prev => prev.filter(id => id !== rowId))
                                                        }}
                                                    />
                                                    
                                                    {/* Avatar / Iniciais */}
                                                    <div className={cn("h-10 w-10 rounded-full flex items-center justify-center text-xs font-black shrink-0 shadow-inner", style.bg, style.text)}>
                                                        {getInitials(row.nome)}
                                                    </div>
                                                </div>
                                                
                                                <div className="flex-1 min-w-0">
                                                    <div className="flex items-center gap-2 flex-wrap">
                                                        <p className="font-extrabold text-slate-800 text-sm truncate uppercase tracking-tight">{row.nome}</p>
                                                        <div className="flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-[9px] font-bold text-slate-500 uppercase tracking-tighter">
                                                            <FileSpreadsheet className="h-2.5 w-2.5" />
                                                            {row.sheet}
                                                        </div>
                                                        {(row as any).isIgnored && (
                                                            <div className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-200 text-[9px] font-bold text-slate-500 uppercase tracking-tighter">
                                                                <X className="h-2.5 w-2.5" /> Ignorado
                                                            </div>
                                                        )}
                                                    </div>
                                                    
                                                    <div className="flex items-center gap-3 mt-1 underline-offset-2">
                                                        <div className="flex items-center gap-1 text-[10px] font-mono text-slate-400 bg-slate-50 px-1.5 py-0.5 rounded border border-slate-100">
                                                            <Hash className="h-2.5 w-2.5" />
                                                            {fmtCpf(row.cpf || "")}
                                                        </div>
                                                        
                                                        {/* Alertas de Divergência integrados */}
                                                        {activeErrorTab === "nameMismatches" && (
                                                            <div className="flex items-center gap-1 text-[9px] px-2 py-0.5 rounded-md bg-blue-50 text-blue-600 border border-blue-100 font-bold animate-in fade-in slide-in-from-left-1">
                                                                <Info className="h-2.5 w-2.5" />
                                                                SISTEMA: {(row as FoundRow).dbName}
                                                            </div>
                                                        )}
                                                        {activeErrorTab === "duplicates" && (
                                                            <div className="flex items-center gap-1 text-[9px] px-2 py-0.5 rounded-md bg-purple-50 text-purple-600 border border-purple-100 font-bold">
                                                                <RotateCcw className="h-2.5 w-2.5" />
                                                                {duplicateCpfSet.has(`${row.sheet}::${row.cpf}`) ? "DUPLICADO NESTA ABA" : "DUPLICADO ENTRE ABAS"}
                                                            </div>
                                                        )}
                                                        {activeErrorTab === "missingBanks" && (row as any).isIgnoredBank && (
                                                            <div className="flex items-center gap-1 text-[9px] px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200 font-bold animate-in fade-in">
                                                                <Info className="h-2.5 w-2.5" />
                                                                ERRO IGNORADO
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>

                                                <div className="flex items-center gap-6">
                                                    <div className="text-right">
                                                        <p className="text-sm font-black text-slate-800 tabular-nums">{fmtBRL(row.valor)}</p>
                                                        <p className="text-[9px] font-bold text-slate-400 uppercase tracking-widest mt-0.5 opacity-60">Valor Planilha</p>
                                                    </div>

                                                    <div className="flex items-center gap-1.5 border-l border-slate-100 pl-4 py-1">
                                                                        {activeErrorTab === "nameMismatches" && (
                                                            <button
                                                                onClick={() => handleReconcileName(row as FoundRow)}
                                                                className="h-8 px-3 rounded-lg flex items-center gap-2 bg-blue-600 text-white hover:bg-blue-700 transition-all font-black text-[9px] uppercase tracking-wider shadow-sm hover:shadow-blue-200"
                                                            >
                                                                <CheckCircle2 className="h-3 w-3" /> Conciliar
                                                            </button>
                                                        )}
                                                        {activeErrorTab === "duplicates" && (
                                                            <button
                                                                onClick={() => handleMergeDuplicates(row.cpf!)}
                                                                className="h-8 px-3 rounded-lg flex items-center gap-2 bg-purple-600 text-white hover:bg-purple-700 transition-all font-black text-[9px] uppercase tracking-wider shadow-sm hover:shadow-purple-200"
                                                            >
                                                                <RotateCcw className="h-3 w-3" /> Consolidar
                                                            </button>
                                                        )}

                                                        {activeErrorTab === "missingBanks" && (
                                                            <>
                                                                <button
                                                                    onClick={() => {
                                                                        setBankUpdateSelectedIds([])
                                                                        setBankUpdateTarget(row.id!)
                                                                        setBankUpdateForm({
                                                                            bankName: row.bankName || "",
                                                                            bankAgency: row.bankAgency || "",
                                                                            bankAccount: row.bankAccount || "",
                                                                            pixKey: row.pix || ""
                                                                        })
                                                                        setIsBankUpdateOpen(true)
                                                                    }}
                                                                    className="h-8 px-3 rounded-lg flex items-center gap-2 bg-emerald-600 text-white hover:bg-emerald-700 transition-all font-black text-[9px] uppercase tracking-wider shadow-sm hover:shadow-emerald-200"
                                                                >
                                                                    <Building2 className="h-3 w-3" /> Corrigir Banco
                                                                </button>
                                                                <button
                                                                    onClick={() => {
                                                                        if (ignoredBankCpfs.includes(row.cpf)) {
                                                                            setIgnoredBankCpfs(prev => prev.filter(c => c !== row.cpf))
                                                                        } else {
                                                                            setIgnoredBankCpfs(prev => [...prev, row.cpf])
                                                                        }
                                                                    }}
                                                                    className="h-8 px-3 rounded-lg flex items-center gap-2 bg-slate-100 text-slate-700 hover:bg-slate-200 transition-all font-black text-[9px] uppercase tracking-wider shadow-sm"
                                                                >
                                                                    {ignoredBankCpfs.includes(row.cpf) ? "Reconsiderar" : "Ignorar"}
                                                                </button>
                                                            </>
                                                        )}

                                                        {/* Ignorar / Reconsiderar — disponível em todos os tipos (exceto banco que já tem acima) */}
                                                        {activeErrorTab !== "missingBanks" && (
                                                            <button
                                                                onClick={() => {
                                                                    const k = errKey(activeErrorTab, row)
                                                                    if ((row as any).isIgnored) {
                                                                        setIgnoredErrorKeys(prev => { const n = new Set(prev); n.delete(k); return n })
                                                                    } else {
                                                                        setIgnoredErrorKeys(prev => new Set([...prev, k]))
                                                                    }
                                                                }}
                                                                className={`h-8 px-3 rounded-lg flex items-center gap-2 transition-all font-black text-[9px] uppercase tracking-wider shadow-sm ${
                                                                    (row as any).isIgnored
                                                                        ? "bg-blue-50 text-blue-700 hover:bg-blue-100"
                                                                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                                                                }`}
                                                                title={(row as any).isIgnored ? "Reconsiderar este erro" : "Ignorar e não bloquear o fechamento"}
                                                            >
                                                                {(row as any).isIgnored
                                                                    ? <><RotateCcw className="h-3 w-3" /> Reconsiderar</>
                                                                    : <><X className="h-3 w-3" /> Ignorar</>
                                                                }
                                                            </button>
                                                        )}

                                                        <button
                                                            onClick={() => handleDeleteRow(row)}
                                                            className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-300 hover:text-red-600 hover:bg-red-50 hover:border-red-100 border border-transparent transition-all"
                                                            title="Excluir da Folha"
                                                        >
                                                            <Trash2 className="h-3.5 w-3.5" />
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>
                                        )
                                    })}
                                </div>
                            </div>

                            <div className="px-8 py-4 bg-white border-t flex items-center justify-between gap-3">
                                <div>
                                    {activeErrorTab === "missingBanks" && errorGroups.missingBanks.length > 0 && (
                                        <button
                                            onClick={() => {
                                                setIgnoredBankCpfs(errorGroups.missingBanks.map(r => r.cpf))
                                                setIsErrorCorrectionOpen(false)
                                            }}
                                            className="flex items-center gap-1.5 rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition-colors"
                                        >
                                            <X className="h-3.5 w-3.5" /> Ignorar todos os avisos bancários
                                        </button>
                                    )}
                                </div>
                                <Button variant="outline" onClick={() => setIsErrorCorrectionOpen(false)} className="rounded-xl px-6">Fechar</Button>
                            </div>
                        </div>
                    </div>
                </DialogContent>
            </Dialog>
            <BankUpdateDialog 
                open={isBankUpdateOpen}
                onOpenChange={setIsBankUpdateOpen}
                onConfirm={handleBankUpdate}
                form={bankUpdateForm}
                setForm={setBankUpdateForm}
                loading={isUpdatingBank}
                target={bankUpdateTarget}
            />
        </div>
    )
}

// ─── Sub-component ────────────────────────────────────────────────────────────

function SelectField({
    label, value, onChange, options, required, className,
}: {
    label: string; value: string; onChange: (v: string) => void
    options: { value: string; label: string }[]; required?: boolean; className?: string
}) {
    return (
        <div className={cn("relative min-w-0", className)}>
            <select
                aria-label={label || undefined}
                value={value} onChange={(e) => onChange(e.target.value)} required={required}
                className="h-9 w-full min-w-0 appearance-none truncate rounded-md border border-slate-200 bg-white pl-3 pr-8 text-sm text-slate-900 outline-none transition focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
            >
                {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        </div>
    )
}

function FormField({ label, className, children }: { label: string; className?: string; children: React.ReactNode }) {
    return (
        <div className={cn("min-w-0 space-y-1", className)}>
            <p className="text-xs text-slate-500">{label}</p>
            {children}
        </div>
    )
}

const BANNER_TONES = {
    success: { box: "border-emerald-200 bg-emerald-50", icon: "text-emerald-600", Icon: CheckCircle2 },
    info: { box: "border-blue-200 bg-blue-50", icon: "text-blue-600", Icon: Info },
    warning: { box: "border-amber-200 bg-amber-50", icon: "text-amber-600", Icon: AlertTriangle },
}

function StatusBanner({ tone, title, description, children }: {
    tone: keyof typeof BANNER_TONES; title: string; description: string; children: React.ReactNode
}) {
    const { box, icon, Icon } = BANNER_TONES[tone]
    return (
        <div className={cn("mx-4 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2.5", box)}>
            <div className="flex min-w-0 flex-1 basis-64 items-start gap-2.5">
                <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", icon)} />
                <div className="min-w-0">
                    <p className="text-sm font-medium text-slate-900">{title}</p>
                    <p className="text-xs text-slate-600">{description}</p>
                </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">{children}</div>
        </div>
    )
}

function BankUpdateDialog({ 
    open, 
    onOpenChange, 
    onConfirm, 
    form, 
    setForm, 
    loading,
    target
}: { 
    open: boolean; 
    onOpenChange: (o: boolean) => void; 
    onConfirm: () => void;
    form: { bankName: string; bankAgency: string; bankAccount: string; pixKey: string };
    setForm: React.Dispatch<React.SetStateAction<{ bankName: string; bankAgency: string; bankAccount: string; pixKey: string }>>;
    loading: boolean;
    target: "ALL" | string;
}) {
    const isMentoreOrPix = form.bankName === "MENTORE" || form.bankName === "PIX"
    
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2 text-lg font-bold">
                        <Building2 className="h-5 w-5 text-emerald-500" /> 
                        {target === "ALL" ? "Atualizar Banco (Todos)" : "Atualizar Banco"}
                    </DialogTitle>
                </DialogHeader>
                <div className="space-y-4 py-4">
                    <div className="space-y-2">
                        <Label className="text-xs font-bold uppercase tracking-wider text-slate-400">Banco / Forma de Pagamento</Label>
                        <Select 
                            value={form.bankName} 
                            onValueChange={v => setForm(f => ({ ...f, bankName: v }))}
                        >
                            <SelectTrigger className="h-11 rounded-xl">
                                <SelectValue placeholder="Selecione o banco..." />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="PIX">🔵 PAGAR VIA PIX (Sem Agência/Conta)</SelectItem>
                                <SelectItem value="MENTORE">🟢 MENTORE (Sem Agência/Conta)</SelectItem>
                                <SelectItem value="Bradesco">Bradesco</SelectItem>
                                <SelectItem value="Banco do Brasil">Banco do Brasil</SelectItem>
                                <SelectItem value="Itaú">Itaú</SelectItem>
                                <SelectItem value="Santander">Santander</SelectItem>
                                <SelectItem value="Caixa Econômica Federal">Caixa Econômica Federal</SelectItem>
                                <SelectItem value="Nubank">Nubank</SelectItem>
                                <SelectItem value="Banco Inter">Banco Inter</SelectItem>
                                <SelectItem value="PicPay">PicPay</SelectItem>
                                <SelectItem value="Mercado Pago">Mercado Pago</SelectItem>
                                <SelectItem value="PagBank">PagBank</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>
                    
                    {!isMentoreOrPix && (
                        <div className="grid grid-cols-2 gap-4 animate-in fade-in slide-in-from-top-1 duration-200">
                            <div className="space-y-2">
                                <Label className="text-xs font-bold uppercase tracking-wider text-slate-400">Agência</Label>
                                <Input 
                                    placeholder="0000" 
                                    className="h-11 rounded-xl"
                                    value={form.bankAgency} 
                                    onChange={e => setForm(f => ({ ...f, bankAgency: e.target.value }))} 
                                />
                            </div>
                            <div className="space-y-2">
                                <Label className="text-xs font-bold uppercase tracking-wider text-slate-400">Conta</Label>
                                <Input 
                                    placeholder="00000-0" 
                                    className="h-11 rounded-xl"
                                    value={form.bankAccount} 
                                    onChange={e => setForm(f => ({ ...f, bankAccount: e.target.value }))} 
                                />
                            </div>
                        </div>
                    )}
                    
                    <div className="space-y-2">
                        <Label className="text-xs font-bold uppercase tracking-wider text-slate-400">Chave PIX {form.bankName === "PIX" ? "(Obrigatório)" : "(Opcional)"}</Label>
                        <Input 
                            placeholder="CPF, E-mail, Celular ou Aleatória" 
                            className="h-11 rounded-xl"
                            value={form.pixKey} 
                            onChange={e => setForm(f => ({ ...f, pixKey: e.target.value }))} 
                        />
                    </div>

                    {isMentoreOrPix && (
                        <div className="rounded-2xl bg-emerald-50 border border-emerald-100 p-4 flex items-start gap-3 shadow-sm shadow-emerald-100/50">
                            <div className="h-8 w-8 rounded-full bg-white flex items-center justify-center shrink-0 shadow-sm">
                                <Sparkles className="h-4 w-4 text-emerald-500" />
                            </div>
                            <p className="text-[11px] text-emerald-800 leading-relaxed">
                                Para a forma de pagamento <strong className="text-emerald-950 px-1 py-0.5 bg-emerald-100 rounded">{form.bankName}</strong>, os campos de <span className="font-bold">Agência</span> e <span className="font-bold">Conta</span> não são necessários e serão ignorados.
                            </p>
                        </div>
                    )}
                </div>
                <DialogFooter className="gap-3 pt-2">
                    <Button variant="outline" onClick={() => onOpenChange(false)} className="rounded-xl h-11 px-6 font-bold text-xs uppercase tracking-widest text-slate-400">Cancelar</Button>
                    <Button 
                        onClick={onConfirm} 
                        disabled={loading || !form.bankName || (!isMentoreOrPix && (!form.bankAgency || !form.bankAccount)) || (form.bankName === "PIX" && !form.pixKey)}
                        className="bg-emerald-600 hover:bg-emerald-700 rounded-xl h-11 px-8 font-black text-xs uppercase tracking-widest text-white shadow-lg shadow-emerald-200 transition-all active:scale-95"
                    >
                        {loading && <Loader2 className="h-4 w-4 animate-spin mr-2" />}
                        {target === "ALL" ? "Atualizar Todos" : "Confirmar Alteração"}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
