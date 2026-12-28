/**
 * Telefone em E.164. Sem "+", assume Brasil (DDD + número). De outro país, precisa vir com "+".
 * Para outro país padrão, mude só este arquivo.
 */
export function normalizarTelefone(entrada) {
  const bruto = String(entrada ?? "").trim();
  const digitos = bruto.replace(/\D/g, "");
  if (bruto.startsWith("+") && !digitos.startsWith("55")) return /^[1-9]\d{7,14}$/.test(digitos) ? `+${digitos}` : null;
  let n = digitos;
  if (n.startsWith("55") && (n.length === 12 || n.length === 13)) n = n.slice(2);
  if (n.length !== 10 && n.length !== 11) return null;
  if (Number(n.slice(0, 2)) < 11) return null;
  const numero = n.slice(2);
  if (numero.length === 9 ? numero[0] !== "9" : /^[01]/.test(numero)) return null;
  return `+55${n}`;
}

/**
 * O WhatsApp devolve celulares brasileiros antigos SEM o 9º dígito. Sem procurar as duas formas,
 * a mesma pessoa vira dois contatos. A primeira da lista é a que vai para o cadastro (com o 9).
 */
export function variantesTelefone(telefone) {
  const d = String(telefone).replace(/\D/g, "");
  const v = [`+${d}`];
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) {
    const [ddd, resto] = [d.slice(2, 4), d.slice(4)];
    if (resto.length === 8 && /^[6-9]/.test(resto)) v.unshift(`+55${ddd}9${resto}`);
    if (resto.length === 9 && resto[0] === "9") v.push(`+55${ddd}${resto.slice(1)}`);
  }
  return v;
}
