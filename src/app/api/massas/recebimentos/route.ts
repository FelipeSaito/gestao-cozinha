import { NextResponse, type NextRequest } from "next/server";
import { firebaseAdmin } from "@/lib/firebase-admin";
import { calcularEntradaEstoque, dataValida, situacao } from "@/lib/estoque-calculos";
import type { Product } from "@/types";

export const runtime = "nodejs";
const NOMES = { tradicional: "Massa tradicional", especial: "Massa especial" } as const;
const COLECAO = "recebimentosMassa";
const resposta = (dados: unknown, status = 200) => NextResponse.json(dados, {
  status, headers: { "Cache-Control": "private, no-store" },
});
async function acesso(request: NextRequest) {
  const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!token) return null;
  const { auth, db } = firebaseAdmin();
  try {
    const { uid } = await auth.verifyIdToken(token, true);
    const perfil = (await db.collection("perfis").doc(uid).get()).data();
    if (!perfil) return null;
    const perfis = [perfil.perfil, ...(Array.isArray(perfil.perfis) ? perfil.perfis : [])];
    return { db, uid, perfis, nome: typeof perfil.nome === "string" ? perfil.nome : "Funcionário" };
  } catch { return null; }
}
function hojeBrasil() {
  const partes = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const obter = (tipo: string) => partes.find(p => p.type === tipo)?.value;
  return `${obter("year")}-${obter("month")}-${obter("day")}`;
}
function texto(valor: unknown, minimo: number, maximo: number): valor is string {
  return typeof valor === "string" && valor.trim().length >= minimo && valor.trim().length <= maximo;
}

export async function GET(request: NextRequest) {
  const pessoa = await acesso(request);
  if (!pessoa) return resposta({ erro: "Faça login para consultar os recebimentos." }, 401);
  if (!pessoa.perfis.some(p => ["dono", "administracao", "producao"].includes(p))) return resposta({ erro: "Acesso negado." }, 403);
  try {
    const documentos = await pessoa.db.collection(COLECAO).orderBy("registradoEm", "desc").limit(100).get();
    return resposta({ recebimentos: documentos.docs.map(doc => {
      const dado = doc.data();
      return { id: doc.id, tipo: dado.tipo, pacotes: dado.pacotes, unidades: dado.unidades,
        fornecedor: dado.fornecedor, lote: dado.lote, dataRecebimento: dado.dataRecebimento,
        validade: dado.validade, precoPacoteCentavos: dado.precoPacoteCentavos,
        registradoPor: dado.registradoPor };
    }) });
  } catch { return resposta({ erro: "Não foi possível consultar os recebimentos." }, 500); }
}

export async function POST(request: NextRequest) {
  const pessoa = await acesso(request);
  if (!pessoa) return resposta({ erro: "Faça login para receber massa." }, 401);
  if (!pessoa.perfis.some(p => ["dono", "administracao"].includes(p))) return resposta({ erro: "Somente Dono e Administração podem registrar entradas." }, 403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return resposta({ erro: "Envie dados em JSON." }, 415);
  let entrada: unknown;
  try { entrada = await request.json(); } catch { return resposta({ erro: "Dados inválidos." }, 400); }
  if (!entrada || typeof entrada !== "object" || Array.isArray(entrada)) return resposta({ erro: "Dados inválidos." }, 400);
  const d = entrada as Record<string, unknown>;
  if (typeof d.operacaoId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d.operacaoId) ||
    (d.tipo !== "tradicional" && d.tipo !== "especial") ||
    typeof d.pacotes !== "number" || !Number.isSafeInteger(d.pacotes) || d.pacotes < 1 || d.pacotes > 20_000 ||
    !texto(d.fornecedor, 2, 120) || !texto(d.lote, 1, 80) ||
    !dataValida(d.dataRecebimento) || !dataValida(d.validade) ||
    d.dataRecebimento > hojeBrasil() || d.validade < d.dataRecebimento || d.validade < hojeBrasil() ||
    typeof d.precoPacoteCentavos !== "number" || !Number.isSafeInteger(d.precoPacoteCentavos) ||
    d.precoPacoteCentavos <= 0 || d.precoPacoteCentavos > 100_000_000) {
    return resposta({ erro: "Confira tipo, pacotes inteiros, fornecedor, lote, datas e preço por pacote. Não registre massa vencida nem recebimento futuro." }, 400);
  }
  const tipo = d.tipo;
  const pacotes = d.pacotes;
  const unidades = pacotes * 50;
  const precoPacoteCentavos = d.precoPacoteCentavos;
  // Preço em reais por massa, com até quatro casas, como o inventário existente.
  const custoUnitario = precoPacoteCentavos / 5_000;
  const fornecedor = d.fornecedor.trim();
  const lote = d.lote.trim();
  const dataRecebimento = d.dataRecebimento;
  const validade = d.validade;
  const nome = NOMES[tipo];
  const categoria = "Massas";
  const unidade = "unidades";
  const { db, uid } = pessoa;
  const assinatura = JSON.stringify({ tipo, pacotes, precoPacoteCentavos, fornecedor, lote, dataRecebimento, validade });
  const recebimentoRef = db.collection(COLECAO).doc(d.operacaoId);
  const movimentoRef = db.collection("movimentacoesEstoque").doc(`massa-${d.operacaoId}`);
  const novoRef = db.collection("estoquePrincipal").doc();
  try {
    const resultado = await db.runTransaction(async tx => {
      const [registro, movimento, mesmoLote] = await Promise.all([
        tx.get(recebimentoRef), tx.get(movimentoRef),
        tx.get(db.collection("estoquePrincipal").where("lote", "==", lote)),
      ]);
      if (registro.exists) {
        const salvo = registro.data();
        if (salvo?.registradoPorId !== uid || salvo?.assinatura !== assinatura) throw new Error("Identificador de operação já utilizado.");
        return { produtoId: salvo.produtoId as string, repetida: true };
      }
      if (movimento.exists) throw new Error("Movimento já existente. Confira o histórico antes de repetir.");
      const encontrados = mesmoLote.docs.filter(doc => String(doc.data().nome).trim().toLocaleLowerCase("pt-BR") === nome.toLocaleLowerCase("pt-BR"));
      if (encontrados.length > 1) throw new Error("Há produtos duplicados com esse nome e lote. Revise o estoque.");
      const existente = encontrados[0];
      const anterior = existente?.data() as Product | undefined;
      if (anterior && (anterior.validade !== validade || anterior.unidade !== unidade || anterior.categoria !== categoria ||
        !Number.isFinite(anterior.quantidade) || anterior.quantidade < 0 || !Number.isFinite(anterior.custoUnitario) || anterior.custoUnitario < 0)) {
        throw new Error("O lote existente tem dados diferentes. Confira validade, categoria e unidade no estoque principal.");
      }
      const saldoAnterior = anterior?.quantidade ?? 0;
      const calculo = calcularEntradaEstoque(saldoAnterior, anterior?.custoUnitario ?? 0, unidades, custoUnitario);
      const produtoRef = existente?.ref ?? novoRef;
      const produto = { nome, categoria, lote, validade, unidade, quantidade: calculo.saldoNovo,
        custoUnitario: calculo.custoMedio, situacao: situacao(calculo.saldoNovo, validade) };
      if (existente) tx.update(produtoRef, { quantidade: produto.quantidade, custoUnitario: produto.custoUnitario, situacao: produto.situacao });
      else tx.create(produtoRef, produto);
      const agora = new Date();
      tx.create(movimentoRef, { produtoId: produtoRef.id, quantidade: unidades, saldoAnterior,
        saldoNovo: calculo.saldoNovo, custoUnitario, lote, registradoPorId: uid, registradoEm: agora,
        recebimentoMassaId: recebimentoRef.id, fornecedor, dataRecebimento, pacotes, unidadesPorPacote: 50 });
      tx.create(recebimentoRef, { tipo, pacotes, unidades, unidadesPorPacote: 50, precoPacoteCentavos,
        totalCentavos: pacotes * precoPacoteCentavos, fornecedor, lote, dataRecebimento, validade,
        produtoId: produtoRef.id, registradoPorId: uid, registradoPor: pessoa.nome, registradoEm: agora, assinatura });
      return { produtoId: produtoRef.id, repetida: false };
    });
    return resposta({ ok: true, ...resultado, unidades });
  } catch (erro) {
    return resposta({ erro: erro instanceof Error ? erro.message : "Não foi possível registrar a massa." }, 409);
  }
}
