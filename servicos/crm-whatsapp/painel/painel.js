// Painel de exemplo, sem dependências. Todo texto entra por textContent: mensagem de cliente nunca vira HTML.
const $ = (id) => document.getElementById(id);
const h = (tag, props = {}, ...filhos) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k in e) e[k] = v;
    else if (v !== null && v !== false) e.setAttribute(k, v);
  }
  e.append(...filhos.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return e;
};

// o token vem depois do "#": não vai para o servidor nem para o histórico de acessos
const entrada = new URLSearchParams(location.hash.slice(1));
const recebido = entrada.get("token");
if (recebido) { sessionStorage.setItem("crm-token", recebido); history.replaceState(null, "", location.pathname); }
const token = sessionStorage.getItem("crm-token");
const quem = (() => { try { return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(token.split(".")[0].replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)))); } catch { return null; } })();
const admin = quem?.papel === "admin";

async function pedir(metodo, caminho, corpo, tipo) {
  const r = await fetch(`/v1/contas/${encodeURIComponent(quem.conta)}${caminho}`, {
    method: metodo,
    headers: { authorization: `Bearer ${token}`, ...(corpo === undefined ? {} : { "content-type": tipo ?? "application/json" }) },
    body: corpo === undefined ? undefined : tipo ? corpo : JSON.stringify(corpo),
  });
  if (!r.headers.get("content-type")?.startsWith("application/json")) return r.blob();
  const d = await r.json();
  if (r.status === 401) { sessionStorage.removeItem("crm-token"); throw new Error("Seu acesso venceu. Abra o painel de novo pelo sistema."); }
  if (!r.ok) throw new Error(d.erro ?? "Não foi possível concluir.");
  return d;
}
const avisar = (m = "") => { $("aviso").textContent = m; $("aviso").hidden = !m; };
/** desabilita o botão enquanto trabalha: dois cliques não viram dois envios */
const agir = (fn) => async (ev) => {
  ev.preventDefault();
  const b = ev.submitter ?? ev.currentTarget;
  if (b.disabled) return;
  b.disabled = true;
  try { avisar(); await fn(ev); } catch (e) { avisar(e.message); } finally { b.disabled = false; }
};
const hora = (d) => new Date(d).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

let etapas = [];
let temRobo = false; // sem robô, passar a conversa para ele deixaria o cliente sem resposta
let rodada = 0; // trocar de aba encerra a atualização da anterior
function repetir(ms, fn) {
  const minha = rodada;
  const ciclo = async () => {
    if (minha !== rodada) return;
    if (!document.hidden) await fn(() => minha === rodada).catch((e) => minha === rodada && avisar(e.message));
    if (minha === rodada) setTimeout(ciclo, ms);
  };
  return ciclo();
}
const etiquetas = (c) => c.tags?.length > 0 && h("div", { className: "etiquetas" }, c.tags.map((t) => h("span", { className: "etiqueta" }, t.nome)));
// só o id vai na mensagem; o sistema confere de onde ela veio e abre a página
const verPagina = (id) => window.parent !== window && h("button", { type: "button", onclick: () => window.parent.postMessage({ tipo: "crm-contato", id }, "*") }, "Ver página");
const seletorEtapa = (contato, depois) => h("select", { "aria-label": `Etapa de ${contato.nome}`, onchange: async (ev) => { try { avisar(); await pedir("POST", `/contatos/${contato.id}/etapa`, { etapa: ev.target.value }); await depois?.(); } catch (e) { avisar(e.message); } } },
  contato.etapa ? null : h("option", { value: "", selected: true, disabled: true }, "Sem pedido aberto"),
  etapas.map((e) => h("option", { value: e.slug, selected: e.slug === contato.etapa }, e.nome)));

/** Botão que pede confirmação no próprio lugar: o navegador bloqueia confirm() dentro do sistema. */
function comConfirmacao(rotulo, opcoes) {
  const lugar = h("span", { className: "confirmar" });
  const abrir = h("button", { type: "button", className: "discreto", onclick: () => { lugar.replaceChildren(...opcoes.map(([nome, fn]) => h("button", { type: "button", className: "discreto perigo", onclick: agir(async () => { fechar(); await fn(); }) }, nome)), h("button", { type: "button", className: "discreto", onclick: fechar }, "Cancelar")); lugar.querySelector("button:last-child").focus(); } }, rotulo);
  const fechar = () => lugar.replaceChildren(abrir);
  fechar();
  return lugar;
}

// ------------------------------------------------------------------ conversas
function telaConversas(inicial) {
  let aberta = null;
  let marca = "";
  const minha = rodada;
  const arquivos = new Map(); // a lista é redesenhada: o arquivo já baixado não é pedido outra vez
  const busca = h("input", { type: "search", placeholder: "Buscar nome ou telefone", "aria-label": "Buscar conversa", oninput: () => void listar().catch((e) => avisar(e.message)) });
  const itens = h("div");
  const painel = h("section", { className: "conversa" }, h("p", { className: "bloco suave" }, "Escolha uma conversa."));
  const fecharConversa = () => { aberta = null; raiz.classList.remove("aberta"); painel.replaceChildren(h("p", { className: "bloco suave" }, "Conversa apagada. Escolha outra.")); };
  const todas = h("div", { className: "todas", hidden: true }, comConfirmacao("Apagar todas", [["Sim, apagar todas do CRM", async () => { await pedir("POST", "/conversas/limpar"); fecharConversa(); await listar(); }]]));
  const raiz = h("div", { className: "conversas" }, h("div", { className: "lista" }, busca, todas, itens), painel);

  async function listar() {
    const l = await pedir("GET", `/conversas?busca=${encodeURIComponent(busca.value)}`);
    todas.hidden = !admin || l.length < 2 || busca.value !== ""; // com busca, "todas" confundiria: apaga além do que aparece
    if (itens.querySelector(".perigo")) return; // não fecha a confirmação que está aberta
    itens.replaceChildren(...(l.length ? l.map((c) => h("div", { className: "entrada" }, h("button", { className: "item", "aria-current": c.id === aberta ? "true" : null, onclick: () => void abrir(c.id) },
      c.nao_lidas > 0 && h("b", { className: "novas", title: "Não lidas" }, String(c.nao_lidas)), h("b", {}, c.nome), h("span", { className: "suave" }, c.ultima || c.telefone), h("small", {}, `${hora(c.ultima_mensagem_em)}${c.modo === "bot" ? " · robô" : ""}${c.status === "encerrada" ? " · encerrada" : ""}`)), admin && comConfirmacao("Apagar", [["Apagar do CRM", async () => { await pedir("POST", `/conversas/${c.id}/limpar`); if (aberta === c.id) fecharConversa(); await listar(); }]]))) : [h("p", { className: "suave" }, "Nenhuma conversa.")]));
  }

  function midia(m) {
    if (!m.midia_mime || m.apagada_em) return null;
    const lugar = h("div");
    const mostrar = (url) => lugar.replaceChildren(m.midia_mime.startsWith("image/") ? h("img", { src: url, alt: "Imagem da conversa" }) : m.midia_mime.startsWith("audio/") ? h("audio", { controls: true, src: url }) : h("a", { href: url, download: "documento.pdf" }, "Salvar o PDF"));
    if (arquivos.has(m.id)) mostrar(arquivos.get(m.id));
    else lugar.append(h("button", { type: "button", onclick: agir(async () => { const url = URL.createObjectURL(await pedir("GET", `/mensagens/${m.id}/arquivo`)); arquivos.set(m.id, url); mostrar(url); }) }, "Abrir arquivo"));
    return lugar;
  }
  const apagar = (m) => {
    const feito = (caminho) => async () => { await pedir("POST", `/mensagens/${m.id}/${caminho}`); await desenhar(); await listar(); };
    const paraTodos = m.autor !== "contato" && m.status === "enviada" && !m.apagada_em && Date.now() - new Date(m.criada_em) < 48 * 3_600_000;
    const opcoes = [paraTodos && ["Apagar para todos", feito("apagar")], admin && m.status !== "enviando" && ["Apagar só do CRM", feito("ocultar")]].filter(Boolean);
    return opcoes.length > 0 && comConfirmacao("Apagar", opcoes);
  };
  const balao = (m, todas) => {
    const meu = m.autor !== "contato";
    const citada = m.resposta_a && todas.find((x) => x.id === m.resposta_a);
    const estado = m.status === "falhou" ? `Não enviada: ${m.erro}` : m.status === "enviando" ? "enviando" : meu ? ["enviada", "entregue", "lida"][m.entrega] : "";
    return h("div", { className: `msg${meu ? " minha" : ""}${m.status === "falhou" ? " falhou" : ""}` },
      citada && h("small", {}, `Em resposta a: ${citada.texto.slice(0, 80)}`),
      m.apagada_em ? h("i", {}, "Mensagem apagada") : m.texto, midia(m),
      h("small", {}, [m.autor_nome ?? { bot: "Robô", celular: "Pelo celular", sistema: "Automática" }[m.autor], hora(m.criada_em), m.editada_em && "editada", estado, m.reacao_contato, m.reacao_equipe].filter(Boolean).join(" · ")), apagar(m));
  };

  let desenhar = async () => {};
  async function abrir(id) {
    aberta = id;
    marca = "";
    avisar();
    raiz.classList.add("aberta");
    const topo = h("div", { className: "linha" });
    const msgs = h("div", { className: "mensagens", tabIndex: 0, "aria-label": "Mensagens" });
    const texto = h("textarea", { rows: 2, maxLength: 4000, placeholder: "Escreva a mensagem", "aria-label": "Mensagem", onkeydown: (ev) => { if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); form.requestSubmit(enviar); } } });
    const arquivo = h("input", { type: "file", accept: "image/jpeg,image/png,application/pdf,audio/*", hidden: true });
    const enviar = h("button", { className: "principal" }, "Enviar");
    const anexar = h("button", { type: "button", onclick: () => arquivo.click() }, "Anexar");
    const conferir = (r) => { if (r.status === "falhou") throw new Error(r.erro); };
    const form = h("form", { className: "linha", onsubmit: agir(async () => {
      const t = texto.value.trim();
      if (!t) return;
      texto.value = "";
      try { conferir(await pedir("POST", `/conversas/${id}/mensagens`, { texto: t, chave: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}` })); } catch (e) { if (!texto.value) texto.value = t; throw e; } finally { await desenhar(); }
    }) }, anexar, arquivo, texto, enviar);
    arquivo.addEventListener("change", async () => {
      const f = arquivo.files[0];
      arquivo.value = "";
      if (!f) return;
      anexar.disabled = true;
      try { avisar(); conferir(await pedir("POST", `/conversas/${id}/arquivos?nome=${encodeURIComponent(f.name)}&legenda=${encodeURIComponent(texto.value.trim())}`, f, f.type || "application/octet-stream")); texto.value = ""; } catch (e) { avisar(e.message); } finally { anexar.disabled = false; await desenhar(); }
    });
    painel.replaceChildren(topo, msgs, form);

    desenhar = async () => {
      const { conversa, mensagens } = await pedir("GET", `/conversas/${id}/mensagens`);
      if (aberta !== id || minha !== rodada) return;
      const nova = JSON.stringify([conversa, mensagens]);
      if (nova === marca) return;
      marca = nova;
      const contato = await pedir("GET", `/contatos/${conversa.contato_id}`);
      if (aberta !== id) return;
      const acao = (a, rotulo) => h("button", { type: "button", onclick: agir(async () => { await pedir("POST", `/conversas/${id}/acao`, { acao: a }); await desenhar(); await listar(); }) }, rotulo);
      if (!topo.contains(document.activeElement)) topo.replaceChildren(...[h("button", { type: "button", className: "voltar", onclick: () => { aberta = null; raiz.classList.remove("aberta"); } }, "Voltar"), h("b", {}, conversa.nome), h("small", {}, conversa.telefone), etiquetas(contato), seletorEtapa(contato), verPagina(contato.id),
        conversa.modo === "bot" ? acao("assumir", "Assumir do robô") : temRobo && acao("devolver", "Passar para o robô"), conversa.status === "aberta" && acao("encerrar", "Marcar como resolvido"),
        admin && mensagens.length > 0 && comConfirmacao("Limpar conversa", [["Apagar tudo do CRM", async () => { await pedir("POST", `/conversas/${id}/limpar`); fecharConversa(); await listar(); }]])].filter(Boolean));
      const noFim = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 80;
      msgs.replaceChildren(...mensagens.map((m) => balao(m, mensagens)));
      if (noFim) msgs.scrollTop = msgs.scrollHeight;
      if (conversa.nao_lidas) await pedir("POST", `/conversas/${id}/acao`, { acao: "ler" });
    };
    try { await desenhar(); msgs.scrollTop = msgs.scrollHeight; await listar(); texto.focus(); } catch (e) { avisar(e.message); }
  }
  $("tela").replaceChildren(raiz);
  if (inicial) void abrir(inicial);
  void repetir(4000, async () => { await listar(); if (aberta) await desenhar(); });
}
const conversar = async (contatoId) => { const { id } = await pedir("POST", `/contatos/${contatoId}/conversa`); ir("Conversas", id); };

// ------------------------------------------------------------------ funil
async function telaFunil() {
  const minha = rodada;
  const colunas = await pedir("GET", "/funil");
  if (minha !== rodada) return;
  $("tela").replaceChildren(h("div", { className: "funil" }, colunas.map((e) => {
    const titulo = h("h2", {}, `${e.nome} (${e.total})`);
    if (e.cor) titulo.style.borderColor = e.cor;
    return h("section", { className: "coluna" }, titulo, e.contatos.map((c) => h("article", { className: "cartao" }, h("b", {}, c.nome), h("small", {}, c.telefone), etiquetas(c), seletorEtapa(c, telaFunil), h("div", { className: "linha" }, h("button", { onclick: agir(() => conversar(c.id)) }, "Conversar"), verPagina(c.id)))),
      e.total > e.contatos.length && h("small", {}, `Mostrando ${e.contatos.length}. Veja os outros em Contatos.`));
  })));
}

// ------------------------------------------------------------------ contatos
async function telaContatos() {
  const minha = rodada;
  const lista = h("div", { className: "bloco" });
  let pagina = 1;
  let pedido = 0;
  const busca = h("input", { type: "search", placeholder: "Buscar", "aria-label": "Buscar contato", oninput: () => { pagina = 1; void carregar().catch((e) => avisar(e.message)); } });
  const tags = await pedir("GET", "/tags");
  const filtro = h("select", { "aria-label": "Filtrar por etiqueta", onchange: () => { pagina = 1; void carregar().catch((e) => avisar(e.message)); } }, h("option", { value: "" }, "Todas as etiquetas"), tags.map((t) => h("option", { value: t.nome }, t.nome)));
  const [nome, fone] = [h("input", { placeholder: "Nome", "aria-label": "Nome", required: true }), h("input", { placeholder: "Telefone com DDD", "aria-label": "Telefone", required: true })];
  const novo = h("form", { className: "linha", onsubmit: agir(async (ev) => { await pedir("POST", "/contatos", { nome: nome.value, telefone: fone.value, origem: "Cadastro manual" }); ev.target.reset(); await carregar(); }) }, nome, fone, h("button", { className: "principal" }, "Salvar contato"));
  const planilha = admin && h("button", { onclick: agir(async () => { const u = URL.createObjectURL(await pedir("GET", "/contatos/planilha")); h("a", { href: u, download: "contatos.csv" }).click(); setTimeout(() => URL.revokeObjectURL(u), 10_000); }) }, "Baixar planilha");
  async function carregar() {
    const meu = ++pedido;
    const r = await pedir("GET", `/contatos?pagina=${pagina}&busca=${encodeURIComponent(busca.value)}&tag=${encodeURIComponent(filtro.value)}`);
    if (meu !== pedido) return;
    lista.replaceChildren(h("small", {}, `${r.total} contato(s)`), ...r.contatos.map((c) => h("article", { className: "cartao" }, h("b", {}, c.nome), h("small", {}, [c.telefone, c.email, c.origem, c.aceita_marketing && "aceita marketing"].filter(Boolean).join(" · ")), etiquetas(c),
      h("div", { className: "linha" }, seletorEtapa(c), h("button", { onclick: agir(() => conversar(c.id)) }, "Conversar"), verPagina(c.id), h("button", { onclick: agir((ev) => verNotas(c, ev.currentTarget.closest("article"))) }, "Notas")))),
      h("div", { className: "linha" }, pagina > 1 && h("button", { onclick: agir(() => { pagina--; return carregar(); }) }, "Anteriores"), pagina * 50 < r.total && h("button", { onclick: agir(() => { pagina++; return carregar(); }) }, "Próximos")));
  }
  async function verNotas(c, cartao) {
    const notas = await pedir("GET", `/contatos/${c.id}/notas`);
    cartao.querySelector(".notas")?.remove();
    const t = h("input", { placeholder: "Nova nota", "aria-label": "Nova nota", required: true });
    cartao.append(h("div", { className: "notas" }, notas.length ? notas.map((n) => h("p", {}, n.texto, h("br"), h("small", {}, `${n.autor_nome ?? ""} ${hora(n.criada_em)}`))) : h("p", { className: "suave" }, "Nenhuma nota."), h("form", { className: "linha", onsubmit: agir(async () => { await pedir("POST", `/contatos/${c.id}/notas`, { texto: t.value }); await verNotas(c, cartao); }) }, t, h("button", {}, "Anotar"))));
  }
  if (minha !== rodada) return;
  $("tela").replaceChildren(h("div", { className: "bloco" }, novo, h("div", { className: "linha" }, busca, filtro, planilha)), lista);
  await carregar();
}

// A conexao (QR code) fica no sistema, em Configuracoes > WhatsApp.
const mostrarSituacao = (s) => { $("situacao").textContent = `WhatsApp ${s.status}`; };

const telas = { Conversas: telaConversas, Funil: telaFunil, Contatos: telaContatos };
function ir(nome, dado) {
  rodada++;
  avisar();
  for (const b of $("abas").children) b.textContent === nome ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current");
  void Promise.resolve(telas[nome](dado)).catch((e) => avisar(e.message));
}
if (!quem) avisar("Abra o painel pelo seu sistema: falta o token de acesso.");
else {
  $("abas").append(...Object.keys(telas).map((n) => h("button", { onclick: () => ir(n) }, n)));
  try {
    etapas = await pedir("GET", "/etapas");
    temRobo = (await pedir("GET", "")).bot_ativo;
    const s = await pedir("GET", "/whatsapp");
    mostrarSituacao(s);
    if (entrada.get("contato")) await conversar(entrada.get("contato")).catch((e) => { ir("Conversas"); avisar(e.message); });
    else ir("Conversas");
    setInterval(() => { if (!document.hidden) void pedir("GET", "/whatsapp").then(mostrarSituacao, () => {}); }, 20_000);
  } catch (e) { avisar(e.message); }
}
