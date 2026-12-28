export type Setor = { id: string; name: string; parentId: string | null }

/** No cadastro de Unidades, a principal é a cidade e a que fica dentro dela é a secretaria. */
export function localDoSetor(setorId: string | null | undefined, setores: Setor[]): { cidade: string | null; secretaria: string | null } {
    const porId = new Map(setores.map(s => [s.id, s]))
    const setor = setorId ? porId.get(setorId) : undefined
    if (!setor) return { cidade: null, secretaria: null }
    let topo = setor
    for (let i = 0; i < 10 && topo.parentId; i++) {
        const acima = porId.get(topo.parentId)
        if (!acima) break
        topo = acima
    }
    return { cidade: topo.name, secretaria: topo === setor ? null : setor.name }
}

const PREFIXOS = ["Cidade: ", "Secretaria: ", "Cargo: ", "Unidade: "] // "Unidade" é da versão anterior: sai ao atualizar

/** Etiquetas que vêm do cadastro. As criadas à mão no CRM são mantidas. CPF, salário e banco nunca entram. */
export function etiquetasDoFuncionario(
    f: { status: string | null; position: string | null; cidade: string | null; secretaria: string | null },
    atuais: string[],
): string[] {
    const novas = ["Funcionário", f.status === "ACTIVE" ? "Ativo" : "Inativo"]
    for (const [nome, valor] of [["Cidade", f.cidade], ["Secretaria", f.secretaria], ["Cargo", f.position]] as const) {
        const v = (valor ?? "").replace(/\s+/g, " ").trim()
        if (v && v.toUpperCase() !== "A DEFINIR") novas.push(`${nome}: ${v}`.slice(0, 60).trim())
    }
    const doCadastro = (t: string) => ["Funcionário", "Ativo", "Inativo"].includes(t) || PREFIXOS.some(p => t.startsWith(p))
    return [...novas, ...atuais.filter(t => !doCadastro(t))].slice(0, 30)
}
