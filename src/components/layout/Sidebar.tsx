"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { useSession, signOut } from "next-auth/react"
import { useState, useRef, useEffect, useCallback } from "react"
import {
  LayoutDashboard,
  Building2,
  AlertTriangle,
  BarChart3,
  Settings,
  Users,
  LogOut,
  Landmark,
  FileSpreadsheet,
  MessageSquare,
  FileText,
  Receipt,
  QrCode,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"

const mainNav = [
  { href: "/dashboard",        label: "Dashboard",          icon: LayoutDashboard, feature: null },
  { href: "/funcionarios",     label: "Funcionários",       icon: Users,           feature: "funcionarios" },
  { href: "/unidades",         label: "Unidades",           icon: Building2,       feature: "unidades" },
  { href: "/nfs",              label: "NFs",                icon: Receipt,         feature: "nfs" },
  { href: "/folha-pagamento",  label: "Folha de Pagamento", icon: FileSpreadsheet, feature: "folha_pagamento" },
  { href: "/comprovante",      label: "Extrato em Lote",    icon: FileText,        feature: "comprovante" },
  { href: "/crm",              label: "CRM",                icon: MessageSquare,   feature: "whatsapp" },
  { href: "/relatorios",       label: "Relatórios",         icon: BarChart3,       feature: "relatorios" },
]

const configNav = [
  { href: "/alertas",          label: "Alertas Financeiros",icon: AlertTriangle,   feature: null },
  { href: "/bancos",           label: "Bancos",             icon: Landmark,        feature: "bancos" },
  { href: "/usuarios",         label: "Usuários",           icon: Users,           feature: "admin" },
  { href: "/configuracoes/whatsapp", label: "WhatsApp",     icon: QrCode,          feature: "admin" },
  { href: "/configuracoes",    label: "Configurações Gerais",icon: Settings,        feature: "admin" },
]

function initials(name: string) {
  return name.split(" ").slice(0, 2).map((n) => n[0]).join("").toUpperCase()
}

const NavItem = ({
  href,
  label,
  icon: Icon,
  isSubItem = false,
  collapsed,
  pathname,
  onMouseEnter,
  onMouseLeave,
}: {
  href: string
  label: string
  icon: React.ElementType
  isSubItem?: boolean
  collapsed: boolean
  pathname: string
  onMouseEnter: (e: React.MouseEvent, label: string) => void
  onMouseLeave: () => void
}) => (
  <Link
    href={href}
    onMouseEnter={e => onMouseEnter(e, label)}
    onMouseLeave={onMouseLeave}
    aria-label={label}
    aria-current={pathname === href ? "page" : undefined}
  >
    <span
      className={cn(
        "flex h-8 items-center rounded-md text-[13px] transition-colors",
        collapsed ? "justify-center" : isSubItem ? "gap-2.5 pl-9 pr-2.5" : "gap-2.5 px-2.5",
        pathname === href
          ? "bg-blue-50 font-medium text-blue-700"
          : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
      )}
    >
      <Icon className={cn("shrink-0", isSubItem ? "h-3.5 w-3.5" : "h-4 w-4")} />
      {!collapsed && <span className="truncate">{label}</span>}
    </span>
  </Link>
)

export function Sidebar() {
  const pathname = usePathname()
  const { data: session } = useSession()
  const user = session?.user
  const [collapsed, setCollapsed] = useState(false)
  const [configExpanded, setConfigExpanded] = useState(false)
  const sidebarRef = useRef<HTMLElement>(null)
  const [allowedFeatures, setAllowedFeatures] = useState<Record<string, boolean> | null>(null)
  const [tooltip, setTooltip] = useState<{ label: string; top: number } | null>(null)

  const showTooltip = useCallback((e: React.MouseEvent, label: string) => {
    if (!collapsed) return
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setTooltip({ label, top: rect.top + rect.height / 2 })
  }, [collapsed])

  const hideTooltip = useCallback(() => { setTooltip(null) }, [])

  useEffect(() => {
    if (!session?.user) return
    if (session.user.role === "ADMIN") { setAllowedFeatures(null); return }
    fetch("/api/permissions")
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (data?.isAdmin) { setAllowedFeatures(null); return }
        setAllowedFeatures(data?.permissions ?? {})
      })
      .catch(() => setAllowedFeatures(null))
  }, [session?.user?.role, session?.user?.companyId])

  function isAllowed(feature: string | null): boolean {
    if (user?.role === "ADMIN") return true
    if (feature === "admin") return false
    if (!feature || !allowedFeatures) return true
    return allowedFeatures[feature] !== false
  }

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (!collapsed && sidebarRef.current && !sidebarRef.current.contains(e.target as Node)) {
        setCollapsed(true)
      }
    }
    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [collapsed])

  // Auto-expand group if a sub-item is active
  useEffect(() => {
    if (configNav.some(item => pathname === item.href)) {
      setConfigExpanded(true)
    }
  }, [pathname])

  return (
    <aside
      ref={sidebarRef}
      className={cn(
        "z-40 flex h-screen shrink-0 flex-col border-r border-slate-200 bg-white transition-[width] duration-200",
        collapsed ? "w-14" : "w-56"
      )}
    >
      {/* Logo */}
      <div className={cn("flex h-14 shrink-0 items-center", collapsed ? "justify-center" : "gap-2.5 px-4")}>
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-blue-600">
          <Landmark className="h-4 w-4 text-white" />
        </div>
        {!collapsed && (
          <div>
            <p className="text-sm font-semibold leading-tight tracking-tight text-slate-900">PEPACORP</p>
            <p className="text-[11px] leading-tight text-slate-500">Controle Financeiro</p>
          </div>
        )}
      </div>

      {/* Main nav */}
      <nav className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2">
        {mainNav.filter(item => isAllowed(item.feature)).map((item) => (
          <NavItem key={item.href} {...item} collapsed={collapsed} pathname={pathname} onMouseEnter={showTooltip} onMouseLeave={hideTooltip} />
        ))}

        {/* Configurações Group */}
        <div className="mt-2 border-t border-slate-100 pt-2 text-slate-600">
          <button
            onClick={() => {
              if (collapsed) setCollapsed(false)
              setConfigExpanded(!configExpanded)
            }}
            onMouseEnter={e => showTooltip(e, "Configurações")}
            onMouseLeave={hideTooltip}
            className={cn(
              "flex h-8 w-full items-center rounded-md text-[13px] transition-colors hover:bg-slate-100 hover:text-slate-900",
              collapsed ? "justify-center" : "justify-between gap-2.5 px-2.5",
              (configExpanded || configNav.some(i => pathname === i.href)) && !collapsed && "text-slate-900"
            )}
          >
            <div className="flex items-center gap-2.5">
              <Settings className="h-4 w-4 shrink-0" />
              {!collapsed && <span>Configurações</span>}
            </div>
            {!collapsed && (
              <ChevronDown className={cn("h-3.5 w-3.5 transition-transform duration-200", configExpanded && "rotate-180")} />
            )}
          </button>
          
          {configExpanded && !collapsed && (
            <div className="mt-0.5 flex flex-col gap-0.5 animate-in fade-in slide-in-from-top-2 duration-200">
              {configNav.filter(item => isAllowed(item.feature)).map((item) => (
                <NavItem key={item.href} {...item} isSubItem collapsed={collapsed} pathname={pathname} onMouseEnter={showTooltip} onMouseLeave={hideTooltip} />
              ))}
            </div>
          )}
        </div>
      </nav>

      {/* Collapse toggle */}
      <div className={cn("flex py-1.5", collapsed ? "justify-center" : "justify-end px-2")}>
        <button
          onClick={() => setCollapsed(!collapsed)}
          className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors"
          title={collapsed ? "Expandir menu" : "Recolher menu"}
        >
          {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
        </button>
      </div>

      {/* User profile */}
      <div className={cn("flex items-center border-t border-slate-200 py-3", collapsed ? "justify-center" : "gap-2.5 px-3")}>
        <Avatar className="h-7 w-7 shrink-0" title={collapsed ? (user?.name ?? "Usuário") : undefined}>
          <AvatarFallback className="bg-slate-100 text-[11px] font-medium text-slate-700">
            {user?.name ? initials(user.name) : "??"}
          </AvatarFallback>
        </Avatar>
        {!collapsed && (
          <>
            <div className="flex-1 overflow-hidden">
              <p className="truncate text-[13px] font-medium leading-tight text-slate-900">{user?.name ?? "Usuário"}</p>
              <p className="truncate text-[11px] leading-tight text-slate-500">{user?.role ?? "RH"}</p>
            </div>
            <button
              onClick={() => signOut({ callbackUrl: "/login" })}
              className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              title="Sair"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </>
        )}
        {collapsed && (
          <div className="sr-only">
            <button onClick={() => signOut({ callbackUrl: "/login" })}>Sair</button>
          </div>
        )}
      </div>
      {collapsed && (
        <div className="flex justify-center pb-3">
          <button
            onClick={() => signOut({ callbackUrl: "/login" })}
            className="rounded-md p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            title="Sair"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Tooltip flutuante para itens recolhidos */}
      {collapsed && tooltip && (
        <div
          className="pointer-events-none fixed z-[100]"
          style={{ top: tooltip.top, left: 60, transform: "translateY(-50%)" }}
        >
          <div className="flex items-center">
            <div className="h-0 w-0 border-y-[5px] border-r-[6px] border-y-transparent border-r-slate-700" />
            <div className="rounded-md bg-slate-700 px-2.5 py-1.5 text-xs font-semibold text-white shadow-lg whitespace-nowrap">
              {tooltip.label}
            </div>
          </div>
        </div>
      )}
    </aside>
  )
}
