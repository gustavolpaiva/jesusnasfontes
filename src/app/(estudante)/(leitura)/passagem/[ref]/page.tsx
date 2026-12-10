import { asc, inArray } from "drizzle-orm";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { InformarUmErro } from "@/components/acervo/informar-um-erro";
import {
  ErroDoPainel,
  grupoDoSlug,
  LINHAS_POR_PAGINA,
  nosDoDesenhoDaPassagem,
  PainelDeLigacoes,
  TETO_DO_DESLOCAMENTO,
  type TrechosDasSecoes,
} from "@/components/mapa/painel-de-ligacoes";
import { VisaoDasLigacoes } from "@/components/mapa/visao-das-ligacoes";
import { Button } from "@/components/ui/button";
import { comAcervo } from "@/db/com-acervo";
import { mapaPericopeTrecho } from "@/db/schema/mapa-nos";
import { registrarErro } from "@/lib/registro";
import { referenciaDaPassagem } from "@/modules/acervo/citacoes";
import { OuvirProvider } from "@/modules/audio/contexto";
import { exigirSessao } from "@/modules/identidade/sessao";
import {
  GRUPOS_DO_PAINEL,
  type GrupoDoPainel,
  ligacoesDaPassagem,
  type PainelDeLigacoes as PainelLido,
} from "@/modules/mapa/consultas";
import { deEndereco } from "@/modules/mapa/endereco-da-passagem";
import { cortarParaDesenho, LIMITE_DO_DESENHO_LARGO } from "@/modules/mapa/entorno";
import { ID_DO_CENTRO } from "@/modules/mapa/nos-da-visao";
import { ROTULO_TITULO_PROPOSTO_POR_IA } from "@/modules/mapa/rotulos";
import { PASSAGEM } from "@/modules/mapa/textos";
import { PassagemBiblica, PassagemErro } from "@/modules/trilhas/passagem-biblica";
import { contarVersiculos, lerTexto, TETO_DE_VERSICULOS, tituloDaSecao } from "./leitura";

// A leitura de uma Passagem com o painel de ligações (MAPA-10, MAPA-04, MAPA-05; UI-SPEC tela 4). Servidor puro:
// o texto vem da leitura de Passagem da Fase 1 e as ligações, da consulta do plano 03-33, que lê sempre pela política
// de linha do Estudante. O `[ref]` é dado não confiável: `deEndereco` fecha o formato; endereço válido mas não canônico
// responde 308 para a forma canônica; inválido, fora do texto ou maior que 150 versículos responde 404, sem ecoar o
// parâmetro (T-03-58). O desenho (plano 44) entra depois como botão opcional; a lista é a visão que sempre funciona.
export const dynamic = "force-dynamic";

/** Os trechos das seções de Robertson que o painel cita (a Passagem paralela de uma seção). */
async function trechosDasSecoes(painel: PainelLido): Promise<TrechosDasSecoes> {
  const ids = new Set<string>();
  for (const grupo of [painel.grupos.paralelas, painel.grupos.referenciasCruzadas]) {
    for (const l of grupo?.linhas ?? []) if (l.alvo.tipo === "pericope") ids.add(l.alvo.id);
  }
  const mapa = new Map<string, { inicio: number; fim: number }[]>();
  if (ids.size === 0) return mapa;
  const linhas = await comAcervo(async (tx) =>
    tx
      .select({
        id: mapaPericopeTrecho.pericopeId,
        inicio: mapaPericopeTrecho.inicio,
        fim: mapaPericopeTrecho.fim,
      })
      .from(mapaPericopeTrecho)
      .where(inArray(mapaPericopeTrecho.pericopeId, [...ids]))
      .orderBy(asc(mapaPericopeTrecho.inicio)),
  );
  for (const l of linhas) {
    const lista = mapa.get(l.id) ?? [];
    lista.push({ inicio: l.inicio, fim: l.fim });
    mapa.set(l.id, lista);
  }
  return mapa;
}

/**
 * O painel, com o grupo expandido ACUMULADO: a consulta devolve uma página de 40 a partir de `ate`, e a tela soma as
 * anteriores (sem JavaScript, "Mostrar mais" só acrescenta ao que já estava na página).
 */
async function lerPainel(
  inicio: number,
  fim: number,
  grupo: GrupoDoPainel | undefined,
  ate: number,
): Promise<{ painel: PainelLido; ate: number }> {
  const primeira = await ligacoesDaPassagem({ inicio, fim, ...(grupo ? { grupo } : {}), ate: 0 });
  if (!grupo) return { painel: primeira, ate: 0 };
  const aberto = primeira.grupos[grupo];
  if (!aberto) return { painel: primeira, ate: 0 };
  // O deslocamento além do total não existe: fica na última página.
  const ultimo = Math.max(
    0,
    Math.floor((aberto.total - 1) / LINHAS_POR_PAGINA) * LINHAS_POR_PAGINA,
  );
  const alvo = Math.min(ate, ultimo, TETO_DO_DESLOCAMENTO);
  const linhas = [...aberto.linhas];
  for (let desloc = LINHAS_POR_PAGINA; desloc <= alvo; desloc += LINHAS_POR_PAGINA) {
    const pagina = await ligacoesDaPassagem({ inicio, fim, grupo, ate: desloc });
    linhas.push(...(pagina.grupos[grupo]?.linhas ?? []));
  }
  const grupos = { ...primeira.grupos, [grupo]: { total: aberto.total, linhas } };
  return { painel: { total: primeira.total, grupos } as PainelLido, ate: Math.max(0, alvo) };
}

/**
 * O painel com cada grupo trazendo as suas 40 primeiras Ligações (a página do grupo na prioridade): o desenho
 * escolhe os vizinhos entre TODOS os grupos, e os 40 de maior prioridade de todo o painel estão entre os 40 de
 * maior prioridade de cada grupo. Só consulta o grupo que tem mais do que o painel já trouxe.
 */
async function painelParaODesenho(
  inicio: number,
  fim: number,
  base: PainelLido,
): Promise<PainelLido> {
  const grupos: Record<string, unknown> = { ...base.grupos };
  await Promise.all(
    GRUPOS_DO_PAINEL.map(async (g) => {
      const atual = base.grupos[g];
      if (!atual || atual.linhas.length >= Math.min(atual.total, LINHAS_POR_PAGINA)) return;
      const pagina = await ligacoesDaPassagem({ inicio, fim, grupo: g, ate: 0 });
      const maior = pagina.grupos[g];
      if (maior) grupos[g] = maior;
    }),
  );
  return { total: base.total, grupos } as PainelLido;
}

async function PainelDaPassagem({
  inicio,
  fim,
  endereco,
  referencia,
  grupo,
  ate,
}: {
  inicio: number;
  fim: number;
  endereco: string;
  referencia: string;
  grupo: GrupoDoPainel | undefined;
  ate: number;
}) {
  try {
    const lido = await lerPainel(inicio, fim, grupo, ate);
    // Os vizinhos do desenho: os de maior prioridade entre todos os grupos, cada Ligação uma vez, no máximo 40.
    const completo = await painelParaODesenho(inicio, fim, lido.painel);
    const secoes = await trechosDasSecoes(completo);
    const nos = cortarParaDesenho(
      nosDoDesenhoDaPassagem(completo, { inicio, fim }, secoes),
      LIMITE_DO_DESENHO_LARGO,
    ).nos;
    const centro = { id: ID_DO_CENTRO, rotulo: referencia, tipo: "passagem" } as const;
    return (
      <PainelDeLigacoes
        painel={lido.painel}
        endereco={endereco}
        intervalo={{ inicio, fim }}
        secoes={secoes}
        {...(grupo ? { grupoAberto: grupo } : {})}
        ate={lido.ate}
        envolver={(corpo) =>
          nos.length > 0 ? (
            <VisaoDasLigacoes centro={centro} nos={nos} nivelDoTitulo={3}>
              {corpo}
            </VisaoDasLigacoes>
          ) : (
            corpo
          )
        }
      />
    );
  } catch (erro) {
    // Só o contexto e a classe vão ao registro: o erro do banco não entra nele.
    registrarErro("passagem-ligacoes", erro);
    return <ErroDoPainel href={`/passagem/${endereco}`} />;
  }
}

export default async function PaginaDaPassagem({
  params,
  searchParams,
}: {
  params: Promise<{ ref: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await exigirSessao();
  const { ref } = await params;
  const consulta = await searchParams;

  // `[ref]` é dado não confiável e nunca é ecoado: a forma é fechada (`deEndereco`) e o resto é 404. Endereço válido
  // mas não canônico vai por 308 à forma canônica, com a consulta (`?grupo=`, `?ate=`).
  const endereco = deEndereco(ref);
  if (!endereco) notFound();
  if (endereco.canonico !== ref) {
    const pedido = new URLSearchParams();
    for (const [nome, valor] of Object.entries(consulta)) {
      if (typeof valor === "string") pedido.set(nome, valor);
    }
    const resto = pedido.toString();
    permanentRedirect(`/passagem/${endereco.canonico}${resto ? `?${resto}` : ""}`);
  }
  const { inicio, fim } = endereco;
  if (contarVersiculos(inicio, fim) > TETO_DE_VERSICULOS) notFound();

  const grupo = typeof consulta.grupo === "string" ? grupoDoSlug(consulta.grupo) : undefined;
  const ateBruto = typeof consulta.ate === "string" ? Number.parseInt(consulta.ate, 10) : 0;
  const ate = Number.isInteger(ateBruto) && ateBruto > 0 ? ateBruto : 0;

  const referencia = referenciaDaPassagem(inicio, fim);
  const [titulo, leitura] = await Promise.all([
    tituloDaSecao(inicio, fim),
    lerTexto(inicio, fim, referencia),
  ]);
  if (leitura === "vazio") notFound();

  return (
    <OuvirProvider key={endereco.canonico}>
      <article className="coluna-leitura flex flex-col gap-8">
        <header className="flex flex-col items-start gap-3">
          <Button asChild variant="ghost" className="-ml-4">
            <Link href="/mapa">
              <ArrowLeft aria-hidden="true" strokeWidth={1.5} />
              {PASSAGEM.voltar}
            </Link>
          </Button>
          <p className="text-label text-rubric">{PASSAGEM.eyebrow}</p>
          <h1 className="text-display text-balance [overflow-wrap:anywhere]">{referencia}</h1>
          {titulo ? (
            <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
              {titulo} {ROTULO_TITULO_PROPOSTO_POR_IA}
            </p>
          ) : null}
          <InformarUmErro marca={{ alvo: "passagem", id: endereco.canonico }} />
        </header>
        {leitura === "erro" ? <PassagemErro /> : <PassagemBiblica passagem={leitura} ancoras />}
        <PainelDaPassagem
          inicio={inicio}
          fim={fim}
          endereco={endereco.canonico}
          referencia={referencia}
          grupo={grupo}
          ate={ate}
        />
      </article>
    </OuvirProvider>
  );
}
