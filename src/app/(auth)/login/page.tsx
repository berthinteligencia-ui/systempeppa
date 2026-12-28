"use client"

import { useState } from "react"
import Image from "next/image"
import { signIn } from "next-auth/react"
import { useRouter } from "next/navigation"
import { Landmark, Loader2, Eye, EyeOff, ArrowLeft, CheckCircle2, MessageSquare, FileSpreadsheet, Receipt, BarChart3 } from "lucide-react"
import { requestPasswordReset } from "@/lib/actions/passwordReset"
// Importada daqui (e não de /public) para o middleware não redirecionar a imagem ao login
import loginHero from "./login-hero.jpg"

type View = "login" | "forgot" | "forgot-success"

const features = [
  { icon: MessageSquare, title: "CRM e WhatsApp", text: "Conversas, funil e contatos", isNew: true },
  { icon: FileSpreadsheet, title: "Folha de pagamento", text: "Funcionários e unidades" },
  { icon: Receipt, title: "Notas fiscais", text: "Controle de NFs" },
  { icon: BarChart3, title: "Relatórios", text: "Visão consolidada das finanças" },
]

const inputClass =
  "h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none transition placeholder:text-slate-400 hover:border-slate-300 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20"
const buttonClass =
  "flex h-10 w-full items-center justify-center rounded-lg bg-blue-600 px-4 text-sm font-medium text-white outline-none transition-colors hover:bg-blue-700 focus-visible:ring-2 focus-visible:ring-blue-600/40 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"

function Brand({ onPhoto = false }: { onPhoto?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <div className="flex size-9 items-center justify-center rounded-lg bg-blue-600">
        <Landmark className="h-5 w-5 text-white" />
      </div>
      <div>
        <p className={`font-semibold leading-tight tracking-tight ${onPhoto ? "text-white" : "text-slate-900"}`}>PEPACORP</p>
        <p className={`text-xs leading-tight ${onPhoto ? "text-blue-100" : "text-slate-500"}`}>Gestão financeira e CRM</p>
      </div>
    </div>
  )
}

function ErrorMessage({ children }: { children: React.ReactNode }) {
  return (
    <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">
      {children}
    </p>
  )
}

export default function LoginPage() {
  const router = useRouter()
  const [view, setView] = useState<View>("login")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  // Forgot password state
  const [resetEmail, setResetEmail] = useState("")
  const [resetError, setResetError] = useState("")
  const [resetLoading, setResetLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setLoading(true)
    setError("")

    const form = new FormData(e.currentTarget)
    const result = await signIn("credentials", {
      email: form.get("email"),
      password: form.get("password"),
      redirect: false,
    })

    if (result?.error) {
      const code = (result as any).code ?? result.error
      if (code === "DB_ERROR") {
        setError("Erro de conexão com o banco de dados. Tente novamente em instantes.")
      } else if (code === "USER_NOT_FOUND") {
        setError("E-mail não encontrado. Verifique e tente novamente.")
      } else if (code === "USER_INACTIVE") {
        setError("Conta desativada. Entre em contato com o administrador.")
      } else if (code === "WRONG_PASSWORD") {
        setError("Senha incorreta. Verifique e tente novamente.")
      } else {
        setError("Credenciais inválidas. Verifique seu e-mail e senha.")
      }
      setLoading(false)
      return
    }

    router.push("/dashboard")
  }

  async function handleResetRequest(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setResetLoading(true)
    setResetError("")

    try {
      const result = await requestPasswordReset(resetEmail)
      if (result.success) {
        setView("forgot-success")
      } else {
        setResetError(result.message)
      }
    } catch {
      setResetError("Erro ao processar solicitação. Tente novamente.")
    } finally {
      setResetLoading(false)
    }
  }

  return (
    <div className="grid min-h-screen w-full bg-white lg:grid-cols-[3fr_2fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-blue-950 p-8 lg:flex xl:p-12">
        <Image
          src={loginHero}
          alt=""
          fill
          priority
          placeholder="blur"
          sizes="(min-width: 1024px) 60vw, 1px"
          className="object-cover object-[45%_top]"
        />
        <div className="absolute inset-0 bg-blue-950/20" />
        <div className="absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-blue-950/80 to-transparent" />
        <div className="absolute inset-x-0 bottom-0 h-3/4 bg-gradient-to-t from-blue-950 via-blue-950/90 to-transparent" />

        <div className="relative">
          <Brand onPhoto />
        </div>

        <div className="relative max-w-2xl text-white">
          <h2 className="text-balance text-3xl font-semibold leading-tight tracking-tight xl:text-4xl">
            Finanças, equipe e clientes em um só lugar.
          </h2>
          <ul className="mt-6 grid grid-cols-2 gap-x-6 gap-y-4 border-t border-white/20 pt-5">
            {features.map(({ icon: Icon, title, text, isNew }) => (
              <li key={title} className="flex items-start gap-3">
                <Icon className="mt-0.5 h-5 w-5 shrink-0 text-blue-300" aria-hidden />
                <div>
                  <p className="flex items-center gap-2 text-sm font-medium">
                    {title}
                    {isNew && <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[11px] leading-none text-white">Novo</span>}
                  </p>
                  <p className="mt-0.5 text-[13px] text-blue-100">{text}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <div className="flex flex-col items-center justify-center p-6 sm:p-10">
        <div className="mb-10 lg:hidden">
          <Brand />
        </div>

        <main className="w-full max-w-sm">
          {view === "login" && (
            <>
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">Entrar</h1>
              <p className="mt-1 text-sm text-slate-500">Use suas credenciais corporativas.</p>

              <form onSubmit={handleSubmit} className="mt-6 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="email" className="text-[13px] font-medium text-slate-700">E-mail</label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    placeholder="exemplo@pepacorp.com"
                    className={inputClass}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label htmlFor="password" className="text-[13px] font-medium text-slate-700">Senha</label>
                    <button
                      type="button"
                      onClick={() => { setView("forgot"); setResetError(""); setResetEmail("") }}
                      className="text-[13px] text-blue-600 hover:underline"
                    >
                      Esqueci a senha
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="password"
                      name="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      required
                      placeholder="••••••••"
                      className={`${inputClass} pr-10`}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(v => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-slate-400 transition-colors hover:text-slate-600"
                      aria-label={showPassword ? "Ocultar senha" : "Mostrar senha"}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                {error && <ErrorMessage>{error}</ErrorMessage>}

                <button type="submit" disabled={loading} className={buttonClass}>
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Entrando" /> : "Entrar"}
                </button>
              </form>
            </>
          )}

          {view === "forgot" && (
            <>
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">Recuperar acesso</h1>
              <p className="mt-1 text-sm text-slate-500">
                Enviaremos uma senha temporária para o seu e-mail corporativo.
              </p>

              <form onSubmit={handleResetRequest} className="mt-6 space-y-4">
                <div className="space-y-1.5">
                  <label htmlFor="reset-email" className="text-[13px] font-medium text-slate-700">E-mail</label>
                  <input
                    id="reset-email"
                    type="email"
                    autoComplete="email"
                    required
                    value={resetEmail}
                    onChange={e => setResetEmail(e.target.value)}
                    placeholder="exemplo@pepacorp.com"
                    className={inputClass}
                  />
                </div>

                {resetError && <ErrorMessage>{resetError}</ErrorMessage>}

                <button type="submit" disabled={resetLoading} className={buttonClass}>
                  {resetLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Enviando" /> : "Enviar senha temporária"}
                </button>

                <button
                  type="button"
                  onClick={() => setView("login")}
                  className="flex w-full items-center justify-center gap-1.5 text-[13px] text-slate-500 transition-colors hover:text-slate-900"
                >
                  <ArrowLeft className="h-3.5 w-3.5" /> Voltar ao login
                </button>
              </form>
            </>
          )}

          {view === "forgot-success" && (
            <>
              <CheckCircle2 className="mb-3 h-7 w-7 text-emerald-500" />
              <h1 className="text-xl font-semibold tracking-tight text-slate-900">E-mail enviado</h1>
              <p className="mt-1 text-sm text-slate-500">
                Se o endereço <strong className="font-medium text-slate-700">{resetEmail}</strong> estiver cadastrado, você receberá uma senha temporária em instantes.
              </p>
              <ol className="my-5 list-inside list-decimal space-y-1 rounded-lg bg-slate-50 p-3 text-[13px] text-slate-600">
                <li>Verifique sua caixa de entrada e o spam</li>
                <li>Acesse com a senha temporária recebida</li>
                <li>Crie uma nova senha permanente</li>
              </ol>
              <button type="button" onClick={() => setView("login")} className={buttonClass}>
                Ir para o login
              </button>
            </>
          )}
        </main>

        <p className="mt-10 text-center text-xs text-slate-500">© 2026 PEPACORP</p>
      </div>
    </div>
  )
}
