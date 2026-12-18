"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { onAuthStateChanged } from "firebase/auth";
import { firebaseClient } from "@/lib/firebase";

type Recebimento = {
  id: string; tipo: "tradicional" | "especial"; pacotes: number; unidades: number;
  fornecedor: string; lote: string; dataRecebimento: string; validade: string;
  precoPacoteCentavos: number; registradoPor: string;
};
const campo: CSSProperties = { width: "100%", minWidth: 0, boxSizing: "border-box", minHeight: 52,
  padding: 12, borderRadius: 10, border: "1px solid var(--color-border, #dfe5ec)",
  background: "var(--color-surface, #fff)", color: "var(--color-text-primary, #1f2937)", font: "inherit", fontSize: 16 };
const dinheiro = (centavos: number) => (centavos / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
function hoje() {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const obter = (tipo: string) => p.find(item => item.type === tipo)?.value;
  return `${obter("year")}-${obter("month")}-${obter("day")}`;
}
function precoEmCentavos(texto: string) {
  const valor = texto.trim();
  if (!/^\d+(?:[,.]\d{1,2})?$/.test(valor)) return null;
  const [inteiro, decimal = ""] = valor.replace(",", ".").split(".");
  const centavos = Number(inteiro) * 100 + Number(decimal.padEnd(2, "0"));
  return Number.isSafeInteger(centavos) && centavos > 0 && centavos <= 100_000_000 ? centavos : null;
}
async function consultar(opcoes?: RequestInit) {
  const { auth } = firebaseClient();
  const usuario = auth.currentUser;
  if (!usuario) throw new Error("Entre com sua conta para consultar ou receber massa.");
  const token = await usuario.getIdToken();
  if (auth.currentUser?.uid !== usuario.uid) throw new Error("A sessão mudou. Entre novamente.");
  const resposta = await fetch("/api/massas/recebimentos", { ...opcoes, cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
  if (!resposta.headers.get("content-type")?.includes("application/json")) throw new Error(`Resposta inesperada (HTTP ${resposta.status}). Confira se a nova API foi instalada.`);
  const dados = await resposta.json();
  if (auth.currentUser?.uid !== usuario.uid) throw new Error("A sessão mudou. Entre novamente.");
  if (!resposta.ok) throw new Error(dados.erro ?? "Não foi possível consultar os recebimentos.");
  return dados;
}

export function RecebimentoMassa() {
  const [aberto, setAberto] = useState(false);
  const [tipo, setTipo] = useState<"tradicional" | "especial">("tradicional");
  const [pacotes, setPacotes] = useState("");
  const [fornecedor, setFornecedor] = useState("");
  const [lote, setLote] = useState("");
  const [data, setData] = useState(hoje);
  const [validade, setValidade] = useState("");
  const [preco, setPreco] = useState("");
  const [historico, setHistorico] = useState<Recebimento[]>([]);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState("");
  const [erroHistorico, setErroHistorico] = useState("");
  const [sucesso, setSucesso] = useState("");
  const emAndamento = useRef(false);
  const tentativa = useRef<{ assinatura: string; id: string } | null>(null);
  useEffect(() => {
    let ativo = true;
    let pedido = 0;
    const parar = onAuthStateChanged(firebaseClient().auth, usuario => {
      const atual = ++pedido;
      setHistorico([]); setSucesso(""); setErro(""); tentativa.current = null;
      if (!usuario) { setCarregando(false); setErroHistorico("Entre com sua conta para consultar recebimentos."); return; }
      setCarregando(true);
      void consultar().then(dados => {
        if (ativo && atual === pedido) { setHistorico(dados.recebimentos); setErroHistorico(""); }
      }).catch(falha => { if (ativo && atual === pedido) setErroHistorico(falha instanceof Error ? falha.message : "Erro ao consultar recebimentos."); })
        .finally(() => { if (ativo && atual === pedido) setCarregando(false); });
    });
    return () => { ativo = false; parar(); };
  }, []);
  async function atualizarHistorico() {
    setCarregando(true);
    try { const dados = await consultar(); setHistorico(dados.recebimentos); setErroHistorico(""); }
    catch (falha) { setErroHistorico(falha instanceof Error ? falha.message : "Erro ao consultar recebimentos."); }
    finally { setCarregando(false); }
  }
  const numeroPacotes = Number(pacotes);
  const quantidadeValida = pacotes.trim() !== "" && Number.isSafeInteger(numeroPacotes) && numeroPacotes > 0 && numeroPacotes <= 20_000;
  const centavos = precoEmCentavos(preco);
  async function salvar() {
    if (emAndamento.current) return;
    setErro(""); setSucesso("");
    if (!quantidadeValida || centavos === null || fornecedor.trim().length < 2 || !lote.trim() || !data || !validade || data > hoje() || validade < data || validade < hoje()) {
      setErro("Confira os pacotes inteiros, fornecedor, lote, datas e preço por pacote (exemplo: 25,50)."); return;
    }
    const dados = { tipo, pacotes: numeroPacotes, fornecedor: fornecedor.trim(), lote: lote.trim(),
      dataRecebimento: data, validade, precoPacoteCentavos: centavos };
    const assinatura = JSON.stringify(dados);
    if (tentativa.current?.assinatura !== assinatura) tentativa.current = { assinatura, id: crypto.randomUUID() };
    emAndamento.current = true; setSalvando(true);
    try {
      await consultar({ method: "POST", body: JSON.stringify({ ...dados, operacaoId: tentativa.current.id }) });
      tentativa.current = null;
      setSucesso(`${numeroPacotes} pacote(s) de massa ${tipo}: ${numeroPacotes * 50} unidades recebidas no estoque principal.`);
      setPacotes(""); setLote(""); setValidade(""); setPreco(""); setAberto(false);
      // Falha na atualização do histórico não transforma uma entrada já salva em erro de gravação.
      await atualizarHistorico();
    } catch (falha) { setErro(falha instanceof Error ? falha.message : "Não foi possível registrar o recebimento."); }
    finally { emAndamento.current = false; setSalvando(false); }
  }
  return <section aria-label="Recebimento de massa comprada" style={{ padding: 16, border: "1px solid var(--color-border, #dfe5ec)", borderRadius: 12, background: "var(--color-surface, #fff)", display: "grid", gap: 16 }}>
    <div><h2>Massa do fornecedor</h2><p>Tradicional e especial: 50 massas por pacote. A entrada é registrada no estoque principal em unidades.</p></div>
    <button type="button" style={{ ...campo, cursor: "pointer", fontWeight: 700 }} aria-expanded={aberto} disabled={salvando} onClick={() => setAberto(!aberto)}>{aberto ? "Fechar recebimento" : "Receber massa"}</button>
    {aberto && <form onSubmit={evento => { evento.preventDefault(); void salvar(); }}>
      <p>Registro disponível para Dono e Administração.</p>
      <fieldset disabled={salvando} style={{ border: 0, margin: 0, padding: 0, display: "grid", gap: 14, minWidth: 0 }}>
        <legend style={{ fontWeight: 700 }}>Novo recebimento</legend>
        <div style={{ display: "grid", gap: 14, gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 220px), 1fr))" }}>
          <label>Tipo de massa<select style={campo} value={tipo} onChange={e => setTipo(e.target.value === "especial" ? "especial" : "tradicional")}><option value="tradicional">Tradicional</option><option value="especial">Especial</option></select></label>
          <label>Quantidade de pacotes<input style={campo} type="number" inputMode="numeric" min={1} max={20_000} step={1} required value={pacotes} onChange={e => setPacotes(e.target.value)} /></label>
          <label>Fornecedor<input style={campo} required minLength={2} maxLength={120} value={fornecedor} onChange={e => setFornecedor(e.target.value)} /></label>
          <label>Lote do fornecedor<input style={campo} required maxLength={80} value={lote} onChange={e => setLote(e.target.value)} /></label>
          <label>Data do recebimento<input style={campo} type="date" required max={hoje()} value={data} onChange={e => setData(e.target.value)} /></label>
          <label>Validade<input style={campo} type="date" required min={data > hoje() ? data : hoje()} value={validade} onChange={e => setValidade(e.target.value)} /></label>
          <label>Preço por pacote (R$)<input style={campo} inputMode="decimal" required placeholder="Ex.: 25,50" value={preco} onChange={e => setPreco(e.target.value)} /></label>
        </div>
        <div role="status">{quantidadeValida ? `${numeroPacotes} pacote(s) × 50 = ${numeroPacotes * 50} massas ${tipo === "especial" ? "especiais" : "tradicionais"}` : "Informe a quantidade de pacotes."}{quantidadeValida && centavos !== null && <p>Total da compra: <strong>{dinheiro(numeroPacotes * centavos)}</strong></p>}</div>
        <p>Depois do recebimento, use o fluxo de Transferências para enviar a massa à cozinha.</p>
        <button style={{ ...campo, fontWeight: 700, cursor: "pointer" }} type="submit">{salvando ? "Registrando..." : "Confirmar recebimento"}</button>
      </fieldset>
    </form>}
    {erro && <p role="alert">{erro}</p>}{sucesso && <p role="status">{sucesso}</p>}
    <details><summary style={{ minHeight: 44, cursor: "pointer" }}>Histórico de recebimentos (últimos 100 registros)</summary>
      <button type="button" style={campo} disabled={carregando || salvando} onClick={() => void atualizarHistorico()}>Atualizar histórico</button>
      {carregando && <p role="status">Carregando recebimentos...</p>}
      {erroHistorico && <p role="alert">{erroHistorico}</p>}
      {!carregando && !erroHistorico && historico.length === 0 && <p>Nenhum recebimento registrado.</p>}
      {historico.map(item => <article key={item.id} style={{ paddingBlock: 14, borderBottom: "1px solid var(--color-border, #dfe5ec)" }}>
        <strong>Massa {item.tipo} · {item.pacotes} pacote(s) · {item.unidades} unidades</strong>
        <p>{item.dataRecebimento.split("-").reverse().join("/")} · {item.fornecedor} · Lote {item.lote}</p>
        <p>Validade: {item.validade.split("-").reverse().join("/")} · {dinheiro(item.precoPacoteCentavos)} por pacote · Total: {dinheiro(item.pacotes * item.precoPacoteCentavos)}</p>
        <small>Registrado por {item.registradoPor}</small>
      </article>)}
    </details>
  </section>;
}
