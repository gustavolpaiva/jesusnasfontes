import { and, asc, eq, or } from "drizzle-orm";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { InformarUmErro } from "@/components/acervo/informar-um-erro";
import { StatusMessage } from "@/components/estado/status-message";
import { CabecalhoDoNo } from "@/components/mapa/cabecalho-do-no";
import { ComoLerOsRotulos } from "@/components/mapa/como-ler-os-rotulos";
import { ListaDoNo, nosDoDesenhoDoNo } from "@/components/mapa/lista-do-no";
import { VisaoDasLigacoes } from "@/components/mapa/visao-das-ligacoes";
import { Button } from "@/components/ui/button";
import { comAcervo } from "@/db/com-acervo";
import { mapaPericope, mapaPericopeTrecho } from "@/db/schema/mapa-nos";
import { fonte } from "@/db/schema/texto";
import { registrarErro } from "@/lib/registro";
import { lerNivelDoParametro } from "@/modules/acervo/niveis";
import type { Nivel } from "@/modules/acervo/schemas";
import { exigirSessao } from "@/modules/identidade/sessao";
import {
  type EntornoDoNo,
  entornoDoNo,
  type IntervaloDoEntorno,
  TIPOS_DE_NO,
} from "@/modules/mapa/consultas";
import { cortarParaDesenho, LIMITE_DO_DESENHO_LARGO } from "@/modules/mapa/entorno";
import { ID_DO_CENTRO, type NoDaVisao } from "@/modules/mapa/nos-da-visao";
import { NO } from "@/modules/mapa/textos";

// O entorno de um nó (MAPA-05, MAPA-06; UI-SPEC tela 5): a tela abre em LISTA em qualquer largura
// (o botão "Ver desenho" é do plano 44). Servidor puro: a consulta do plano 03-33 lê sempre pela
// política de linha do Estudante. `tipo` é lista fechada (zod `enum`) e `id` casa `^[a-z0-9_-]+$`;
// tipo ou id inválido, nó inexistente e Tema sem Ligação visível (`entornoDoNo` devolve `null`, o
// Tema escondido não é revelado, T-03-48) respondem 404 sem ecoar o parâmetro. Nó com centenas de
// Ligações usa a mesma tela, paginada de 40 em 40 por `?ate=` (cada página ACUMULA as anteriores:
// sem JavaScript, "Mostrar mais 40" só acrescenta ao que já estava na página, como no painel da
// Passagem). Falha de carga: StatusMessage de erro com "Tentar de novo" (a mesma página).
export const dynamic = "force-dynamic";

const ESQUEMA_TIPO = z.enum(TIPOS_DE_NO);
const RE_ID = /^[a-z0-9_-]+$/;

/** Linhas por página da lista do nó (a mesma da consulta do entorno). */
const POR_PAGINA = 40;
/** O teto de páginas somadas (`?ate=`): 25 páginas de 40 linhas. */
const TETO_DO_DESLOCAMENTO = 24 * POR_PAGINA;

/**
 * O entorno com as páginas ACUMULADAS até `ate`: a consulta devolve uma página de 40 a partir do
 * deslocamento e a tela soma as anteriores (como `lerPainel` da Passagem). `null` quando o nó não
 * existe ou não é visível (a rota responde 404, sem revelar o Tema escondido).
 */
async function lerEntorno(tipo: string, id: string, ate: number): Promise<EntornoDoNo | null> {
  const primeiro = await entornoDoNo({ tipo, id, ate: 0 });
  if (!primeiro) return null;
  if (ate <= 0 || primeiro.proximo === null) return primeiro;
  // O deslocamento além do total não existe: fica na última página.
  const ultimo = Math.max(0, Math.floor((primeiro.total - 1) / POR_PAGINA) * POR_PAGINA);
  const alvo = Math.min(ate, ultimo, TETO_DO_DESLOCAMENTO);
  if (alvo === 0) return primeiro;
  // O total por evangelho vem de TODAS as páginas lidas (a consulta só declara o grupo do
  // evangelho na página em que ele tem linha), então cada página lida também soma o seu.
  const porEvangelho = new Map<number, IntervaloDoEntorno[]>();
  const totalPorLivro = new Map<number, number>();
  for (const g of primeiro.evangelhos) {
    porEvangelho.set(g.livro, [...g.intervalos]);
    totalPorLivro.set(g.livro, g.total);
  }
  let corrente = primeiro;
  for (let desloc = POR_PAGINA; desloc <= alvo; desloc += POR_PAGINA) {
    const pagina = await entornoDoNo({ tipo, id, ate: desloc });
    if (!pagina) break; // o nó não some entre leituras; guarda
    corrente = pagina;
    for (const g of pagina.evangelhos) {
      const lista = porEvangelho.get(g.livro) ?? [];
      porEvangelho.set(g.livro, [...lista, ...g.intervalos]);
      totalPorLivro.set(g.livro, g.total);
    }
  }
  const evangelhos: EntornoDoNo["evangelhos"] = [...porEvangelho.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([livro, intervalos]) => ({
      livro,
      total: totalPorLivro.get(livro) ?? intervalos.length,
      intervalos,
    }));
  return { ...corrente, evangelhos };
}

/** As páginas lidas para o desenho: 10 de 40 intervalos, o bastante para escolher os 40 de maior prioridade. */
const PAGINAS_DO_DESENHO = 10;

/**
 * Os intervalos de que o desenho escolhe os seus vizinhos: o entorno COMPLETO (até `PAGINAS_DO_DESENHO`
 * páginas), não só a página aberta. Já tendo lido tudo, devolve o que a lista leu; senão lê as páginas
 * que faltam em paralelo. Nó com centenas de Ligações (Jesus) cai no teto, e a lista continua mostrando todas.
 */
async function entornoParaODesenho(
  tipo: string,
  id: string,
  lido: EntornoDoNo,
): Promise<EntornoDoNo> {
  const jaLidos = lido.evangelhos.reduce((n, g) => n + g.intervalos.length, 0);
  if (jaLidos >= lido.total) return lido;
  const ultimoDeslocamento = Math.min(
    Math.floor((lido.total - 1) / POR_PAGINA) * POR_PAGINA,
    (PAGINAS_DO_DESENHO - 1) * POR_PAGINA,
  );
  const deslocamentos: number[] = [];
  for (let d = 0; d <= ultimoDeslocamento; d += POR_PAGINA) deslocamentos.push(d);
  const paginas = await Promise.all(deslocamentos.map((ate) => entornoDoNo({ tipo, id, ate })));
  const porEvangelho = new Map<number, IntervaloDoEntorno[]>();
  for (const pagina of paginas) {
    for (const g of pagina?.evangelhos ?? []) {
      porEvangelho.set(g.livro, [...(porEvangelho.get(g.livro) ?? []), ...g.intervalos]);
    }
  }
  return {
    ...lido,
    evangelhos: [...porEvangelho.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([livro, intervalos]) => ({ livro, total: intervalos.length, intervalos })),
  };
}

/** O título da Passagem (a seção de Robertson que coincide, proposto por IA), por `${inicio}:${fim}`. */
async function titulosDasPassagens(entorno: EntornoDoNo): Promise<ReadonlyMap<string, string>> {
  const mapa = new Map<string, string>();
  const pares = entorno.evangelhos.flatMap((g) =>
    g.intervalos.map((i) => ({ inicio: i.inicio, fim: i.fim })),
  );
  if (pares.length === 0) return mapa;
  const linhas = await comAcervo(async (tx) =>
    tx
      .select({
        inicio: mapaPericopeTrecho.inicio,
        fim: mapaPericopeTrecho.fim,
        pt: mapaPericope.tituloPt,
        en: mapaPericope.tituloEn,
      })
      .from(mapaPericopeTrecho)
      .innerJoin(mapaPericope, eq(mapaPericope.id, mapaPericopeTrecho.pericopeId))
      .where(
        or(
          ...pares.map((p) =>
            and(eq(mapaPericopeTrecho.inicio, p.inicio), eq(mapaPericopeTrecho.fim, p.fim)),
          ),
        ),
      )
      .orderBy(asc(mapaPericope.ordem)),
  );
  for (const l of linhas) {
    const chave = `${l.inicio}:${l.fim}`;
    if (!mapa.has(chave)) mapa.set(chave, l.pt ?? l.en);
  }
  return mapa;
}

/** O Nível da Fonte do nó (para o selo do cabeçalho), validado contra a lista fechada. */
async function nivelDaFonte(slug: string): Promise<Nivel | null> {
  const linhas = await comAcervo(async (tx) =>
    tx.select({ nivel: fonte.nivel }).from(fonte).where(eq(fonte.slug, slug)).limit(1),
  );
  return lerNivelDoParametro(linhas[0]?.nivel);
}

export default async function PaginaDoNo({
  params,
  searchParams,
}: {
  params: Promise<{ tipo: string; id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await exigirSessao();
  const { tipo: tipoBruto, id } = await params;
  const consulta = await searchParams;

  // `tipo` e `id` são dado não confiável e nunca são ecoados: a forma é fechada (enum e regex) e o
  // resto é 404, sem o parâmetro no corpo (T-03-60).
  const tipoLido = ESQUEMA_TIPO.safeParse(tipoBruto);
  if (!tipoLido.success || !RE_ID.test(id)) notFound();
  const tipo = tipoLido.data;
  const caminho = `/mapa/no/${tipo}/${id}`;
  const ateBruto = typeof consulta.ate === "string" ? Number.parseInt(consulta.ate, 10) : 0;
  const ate = Number.isInteger(ateBruto) && ateBruto > 0 ? ateBruto : 0;

  let entorno: EntornoDoNo | null;
  let titulos: ReadonlyMap<string, string> = new Map();
  let vizinhos: NoDaVisao[] = [];
  let nivel: Nivel | null = null;
  try {
    entorno = await lerEntorno(tipo, id, ate);
    if (entorno) {
      // O desenho escolhe os vizinhos no entorno inteiro; os títulos cobrem a lista e o desenho.
      const completo = await entornoParaODesenho(tipo, id, entorno);
      titulos = await titulosDasPassagens(completo);
      vizinhos = cortarParaDesenho(
        nosDoDesenhoDoNo(completo, titulos),
        LIMITE_DO_DESENHO_LARGO,
      ).nos;
      if (tipo === "fonte") nivel = await nivelDaFonte(id);
    }
  } catch (erro) {
    // Só o contexto e a classe vão ao registro: o erro do banco não entra nele.
    registrarErro("mapa-no", erro);
    return (
      <div className="mx-auto w-full max-w-[var(--largura-ampla)]">
        <StatusMessage
          tipo="erro"
          acao={
            <Button asChild variant="secondary">
              <Link href={caminho}>{NO.erroDeCargaAcao}</Link>
            </Button>
          }
        >
          {NO.erroDeCarga.replace(/^Erro\. /, "")}
        </StatusMessage>
      </div>
    );
  }
  if (!entorno) notFound();

  return (
    <article className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-8">
      <header className="flex flex-col items-start gap-3">
        <Button asChild variant="ghost" className="-ml-4">
          <Link href="/mapa">
            <ArrowLeft aria-hidden="true" strokeWidth={1.5} />
            {NO.voltar}
          </Link>
        </Button>
        <CabecalhoDoNo entorno={entorno} {...(nivel ? { nivelDaFonte: nivel } : {})} />
        <InformarUmErro marca={{ alvo: "mapa", tipo, id }} />
      </header>
      {vizinhos.length > 0 ? (
        <VisaoDasLigacoes
          centro={{ id: ID_DO_CENTRO, rotulo: entorno.nome, tipo: entorno.tipo }}
          nos={vizinhos}
          nivelDoTitulo={2}
        >
          <ListaDoNo entorno={entorno} titulos={titulos} caminho={caminho} />
        </VisaoDasLigacoes>
      ) : (
        <ListaDoNo entorno={entorno} titulos={titulos} caminho={caminho} />
      )}
      {entorno.tipo === "pessoa" || entorno.tipo === "lugar" ? <ComoLerOsRotulos /> : null}
    </article>
  );
}
