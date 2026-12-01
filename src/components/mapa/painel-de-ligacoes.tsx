import Link from "next/link";
import type { ReactNode } from "react";
import { item as itemDoFiltro, livre as livreDoFiltro } from "@/components/acervo/filtro-nivel";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { ComoLerOsRotulos } from "@/components/mapa/como-ler-os-rotulos";
import { LinhaDeLigacao, type LinhaDeLigacaoProps } from "@/components/mapa/linha-de-ligacao";
import type { OrigemDaLigacaoProps } from "@/components/mapa/origem-da-ligacao";
import { Button } from "@/components/ui/button";
import { referenciaDaPassagem } from "@/modules/acervo/citacoes";
import type { ChaveDeOrigem } from "@/modules/mapa/chaves-de-origem";
import type {
  GrupoDeLigacoes,
  GrupoDoPainel,
  LinhaBase,
  LinhaDeFonte,
  LinhaDeNoNomeado,
  LinhaDePassagemLigada,
  PainelDeLigacoes as PainelLido,
} from "@/modules/mapa/consultas";
import { GRUPOS_DO_PAINEL } from "@/modules/mapa/consultas";
import { paraEndereco } from "@/modules/mapa/endereco-da-passagem";
import type { NoDaVisao } from "@/modules/mapa/nos-da-visao";
import { ROTULO_TITULO_PROPOSTO_POR_IA } from "@/modules/mapa/rotulos";
import { PASSAGEM } from "@/modules/mapa/textos";

// O painel "Ligações desta Passagem" (UI-SPEC tela 4, MAPA-10, MAPA-04, MAPA-05): servidor puro, sem JavaScript
// de cliente. Os grupos vêm na ordem fixa (Paralelas, Referências cruzadas, Pessoas, Lugares, Temas, Fontes) e só
// os que têm ligação; cada grupo mostra as cinco primeiras linhas e, se há mais, o link "Mostrar todas as {n} ..."
// para `?grupo=`; o grupo expandido vem de 40 em 40, com "Mostrar mais {m}" (`?ate=`). Título, nome e Tema são dado
// não confiável: tudo entra como texto React (nenhum HTML do banco). A palavra "Paralela" nunca entra no grupo
// de Referências cruzadas (D-13, D-34); os textos vêm de `PASSAGEM`.
//
// O nome do grupo na URL (`?grupo=`) é kebab-case; o da consulta, camelCase.

export const SLUG_DO_GRUPO: Record<GrupoDoPainel, string> = {
  paralelas: "paralelas",
  referenciasCruzadas: "referencias-cruzadas",
  pessoas: "pessoas",
  lugares: "lugares",
  temas: "temas",
  fontes: "fontes",
};

/** O grupo de um `?grupo=` (kebab-case), ou `undefined` quando o valor não é de nenhum grupo. */
export function grupoDoSlug(valor: string | undefined): GrupoDoPainel | undefined {
  return GRUPOS_DO_PAINEL.find((g) => SLUG_DO_GRUPO[g] === valor);
}

/** Linhas por página do grupo expandido (a mesma da consulta). */
export const LINHAS_POR_PAGINA = 40;

/** O maior deslocamento somado no grupo expandido (`?ate=`): 25 páginas de 40 linhas, no máximo 1.000 linhas na tela. */
export const TETO_DO_DESLOCAMENTO = 24 * LINHAS_POR_PAGINA;

/** Os trechos das seções de Robertson citadas pelo painel, por id da seção, em ordem canônica. */
export type TrechosDasSecoes = ReadonlyMap<string, readonly { inicio: number; fim: number }[]>;

type Item = LinhaDeLigacaoProps & { id: string };

function origemDaLinha(l: LinhaBase): OrigemDaLigacaoProps | null {
  // A Ligação removida nunca chega ao Estudante (a política de linha a esconde); se chegar, não é mostrada.
  if (l.estadoRevisao === "removida") return null;
  return {
    origem: l.origem,
    chave: l.chave as ChaveDeOrigem,
    estado: l.estadoRevisao,
    revisadaEm: l.revisadaEm,
  };
}

function hrefDaPassagem(inicio: number, fim: number): string {
  // Cruzou de livro (não deveria): o endereço fica só com o primeiro versículo, nunca sem destino.
  const endereco = paraEndereco(inicio, fim) ?? paraEndereco(inicio, inicio);
  return endereco ? `/passagem/${endereco}` : "/mapa";
}

function itemDePassagem(
  l: LinhaDePassagemLigada,
  atual: { inicio: number; fim: number },
  secoes: TrechosDasSecoes,
  indice: number,
): Item | null {
  const origem = origemDaLinha(l);
  if (!origem) return null;
  if (l.alvo.tipo === "passagem") {
    const { inicio, fim } = l.alvo;
    const meta =
      l.chave === "theographic" && l.titulo
        ? PASSAGEM.mesmoEvento(l.titulo)
        : l.votos !== null
          ? PASSAGEM.votos(l.votos)
          : (l.titulo ?? undefined);
    return {
      id: `p-${inicio}-${fim}-${indice}`,
      titulo: referenciaDaPassagem(inicio, fim),
      href: hrefDaPassagem(inicio, fim),
      meta,
      origem,
    };
  }
  // A seção de Robertson: a Passagem paralela é o primeiro trecho dela fora da Passagem aberta; o título da seção vai em meta.
  const trecho = (secoes.get(l.alvo.id) ?? []).find(
    (t) => t.fim < atual.inicio || t.inicio > atual.fim,
  );
  return {
    id: `s-${l.alvo.id}-${indice}`,
    // O título da seção é de Robertson transcrito por IA (D-34): leva a marca, no título ou na meta.
    titulo: trecho
      ? referenciaDaPassagem(trecho.inicio, trecho.fim)
      : l.titulo
        ? `${l.titulo} ${ROTULO_TITULO_PROPOSTO_POR_IA}`
        : l.alvo.id,
    href: trecho ? hrefDaPassagem(trecho.inicio, trecho.fim) : "#painel-de-ligacoes",
    meta: trecho && l.titulo ? `${l.titulo} ${ROTULO_TITULO_PROPOSTO_POR_IA}` : undefined,
    origem,
  };
}

function itemDeNo(tipo: "pessoa" | "lugar" | "tema", l: LinhaDeNoNomeado): Item | null {
  const origem = origemDaLinha(l);
  if (!origem) return null;
  return {
    id: `${tipo}-${l.id}`,
    titulo: l.nome,
    href: `/mapa/no/${tipo}/${encodeURIComponent(l.id)}`,
    origem,
  };
}

function itemDeFonte(l: LinhaDeFonte, indice: number): Item {
  return {
    id: `fonte-${l.fonteSlug}-${l.secaoId ?? ""}-${indice}`,
    titulo: l.titulo,
    href: `/acervo/${encodeURIComponent(l.fonteSlug)}`,
    meta: l.secaoTitulo ?? undefined,
    origem:
      l.situacao === "revisada_por_ia"
        ? { origem: "extraida", chave: l.chave, estado: "revisada_por_ia" }
        : { origem: "extraida", chave: l.chave, estado: "nao_revisada" },
  };
}

/** O tipo em palavras de cada vizinho do desenho (o detalhe do nó selecionado). */
const NATUREZA_DO_NO = {
  paralela: "Paralela",
  referenciaCruzada: "Referência cruzada",
  pessoa: "Pessoa",
  lugar: "Lugar",
  tema: "Tema",
  fonte: "Fonte",
} as const;

type GrupoMontado = {
  chave: GrupoDoPainel;
  slug: string;
  rotulo: string;
  natureza: string;
  total: number;
  itens: Item[];
};

function montarGrupos(
  painel: PainelLido,
  atual: { inicio: number; fim: number },
  secoes: TrechosDasSecoes,
): GrupoMontado[] {
  const g = painel.grupos;
  const montado = <T,>(
    chave: GrupoDoPainel,
    grupo: GrupoDeLigacoes<T> | undefined,
    paraItem: (linha: T, indice: number) => Item | null,
  ): GrupoMontado | null => {
    if (!grupo || grupo.total === 0) return null;
    return {
      chave,
      slug: SLUG_DO_GRUPO[chave],
      rotulo: PASSAGEM.grupos[chave],
      natureza: PASSAGEM.natureza[chave],
      total: grupo.total,
      itens: grupo.linhas.flatMap((l, i) => paraItem(l, i) ?? []),
    };
  };
  const todos = [
    montado("paralelas", g.paralelas, (l, i) => itemDePassagem(l, atual, secoes, i)),
    montado("referenciasCruzadas", g.referenciasCruzadas, (l, i) =>
      itemDePassagem(l, atual, secoes, i),
    ),
    montado("pessoas", g.pessoas, (l) => itemDeNo("pessoa", l)),
    montado("lugares", g.lugares, (l) => itemDeNo("lugar", l)),
    montado("temas", g.temas, (l) => itemDeNo("tema", l)),
    montado("fontes", g.fontes, (l, i) => itemDeFonte(l, i)),
  ];
  return todos.filter((x): x is GrupoMontado => x !== null);
}

/**
 * Os vizinhos do desenho da Passagem (plano 03-44): um nó por Ligação visível, com o par de origem, o
 * destino do link e a prioridade do corte (extraída primeiro, votos, depois a ordem do painel). O id
 * é do ALVO, então a mesma Passagem em Paralelas e em Referências cruzadas é um nó só (a de maior
 * prioridade fica, `cortarParaDesenho`). Nada de data: só o carimbo do chip, que já é da lista.
 */
export function nosDoDesenhoDaPassagem(
  painel: PainelLido,
  atual: { inicio: number; fim: number },
  secoes: TrechosDasSecoes,
): NoDaVisao[] {
  const g = painel.grupos;
  const saida: NoDaVisao[] = [];
  let ordem = 0;
  const juntar = (
    id: string,
    item: Item | null,
    dados: Pick<NoDaVisao, "setor" | "tipoLegivel" | "grupo" | "origem"> & { votos: number | null },
  ) => {
    if (!item) return;
    saida.push({
      id,
      rotulo: item.titulo,
      ...dados,
      chave: ordem++,
      href: item.href,
      ...(item.meta ? { meta: item.meta } : {}),
      chip: item.origem,
    });
  };
  const passagens = (
    grupo: GrupoDeLigacoes<LinhaDePassagemLigada> | undefined,
    setor: "paralela" | "referenciaCruzada",
    tipoLegivel: string,
    rotulo: string,
  ) => {
    for (const [i, l] of (grupo?.linhas ?? []).entries()) {
      juntar(
        l.alvo.tipo === "passagem" ? `p-${l.alvo.inicio}-${l.alvo.fim}` : `s-${l.alvo.id}`,
        itemDePassagem(l, atual, secoes, i),
        { setor, tipoLegivel, grupo: rotulo, origem: l.origem, votos: l.votos },
      );
    }
  };
  passagens(g.paralelas, "paralela", NATUREZA_DO_NO.paralela, PASSAGEM.grupos.paralelas);
  passagens(
    g.referenciasCruzadas,
    "referenciaCruzada",
    NATUREZA_DO_NO.referenciaCruzada,
    PASSAGEM.grupos.referenciasCruzadas,
  );
  const nomeados = (
    grupo: GrupoDeLigacoes<LinhaDeNoNomeado> | undefined,
    setor: "pessoa" | "lugar" | "tema",
    rotulo: string,
  ) => {
    for (const l of grupo?.linhas ?? []) {
      juntar(`${setor}-${l.id}`, itemDeNo(setor, l), {
        setor,
        tipoLegivel: NATUREZA_DO_NO[setor],
        grupo: rotulo,
        origem: l.origem,
        votos: l.votos,
      });
    }
  };
  nomeados(g.pessoas, "pessoa", PASSAGEM.grupos.pessoas);
  nomeados(g.lugares, "lugar", PASSAGEM.grupos.lugares);
  nomeados(g.temas, "tema", PASSAGEM.grupos.temas);
  for (const [i, l] of (g.fontes?.linhas ?? []).entries()) {
    juntar(`fonte-${l.fonteSlug}-${l.secaoId ?? ""}`, itemDeFonte(l, i), {
      setor: "fonte",
      tipoLegivel: NATUREZA_DO_NO.fonte,
      grupo: PASSAGEM.grupos.fontes,
      origem: l.origem,
      votos: null,
    });
  }
  return saida;
}

/** A ligação extraída existe? As linhas que a consulta traz primeiro são as extraídas (prioridade). */
function temExtraida(painel: PainelLido): boolean {
  return Object.values(painel.grupos).some((grupo) =>
    grupo?.linhas.some((l) => l.origem === "extraida"),
  );
}

const CLASSE_DO_LINK =
  "text-ui inline-flex min-h-11 items-center self-start rounded-sm font-semibold text-ink underline underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function SecaoDoGrupo({
  grupo,
  base,
  aberto,
  ate,
}: {
  grupo: GrupoMontado;
  /** `/passagem/{endereco}`, sem parâmetros. */
  base: string;
  aberto: boolean;
  ate: number;
}) {
  // Fechado: as cinco primeiras (a consulta já as traz). Expandido: tudo que a página acumulou.
  const mostradas = grupo.itens.length;
  const restante = grupo.total - mostradas;
  const hrefTodas = `${base}?grupo=${grupo.slug}#grupo-${grupo.slug}`;
  const hrefMais = `${base}?grupo=${grupo.slug}&ate=${ate + LINHAS_POR_PAGINA}#grupo-${grupo.slug}`;
  return (
    <div id={`grupo-${grupo.slug}`} className="scroll-mt-6">
      <section data-slot="grupo-de-ligacoes" className="flex flex-col gap-1">
        <h2 className="text-heading text-balance [overflow-wrap:anywhere]">
          {grupo.rotulo} <span className="text-ink-muted">({grupo.total})</span>
        </h2>
        <p className="text-meta text-ink-muted">{grupo.natureza}</p>
        <ul>
          {grupo.itens.map(({ id, ...linha }) => (
            <LinhaDeLigacao key={id} {...linha} />
          ))}
        </ul>
        {restante > 0 && !aberto ? (
          <Link href={hrefTodas} scroll={false} className={CLASSE_DO_LINK}>
            {PASSAGEM.mostrarTodas(grupo.total, grupo.rotulo.toLocaleLowerCase("pt-BR"))}
          </Link>
        ) : null}
        {restante > 0 && aberto && ate + LINHAS_POR_PAGINA <= TETO_DO_DESLOCAMENTO ? (
          <Link href={hrefMais} scroll={false} className={CLASSE_DO_LINK}>
            {PASSAGEM.mostrarMais(Math.min(LINHAS_POR_PAGINA, restante))}
          </Link>
        ) : null}
        {/* No teto, o link seguinte repetiria a mesma página: a tela diz até onde mostra (revisão do Codex, MÉDIA). */}
        {restante > 0 && aberto && ate + LINHAS_POR_PAGINA > TETO_DO_DESLOCAMENTO ? (
          <p className="text-meta text-ink-muted">
            {`Mostramos as primeiras ${mostradas} ligações deste grupo.`}
          </p>
        ) : null}
      </section>
    </div>
  );
}

export function PainelDeLigacoes({
  painel,
  endereco,
  intervalo,
  secoes,
  grupoAberto,
  ate = 0,
  envolver,
}: {
  painel: PainelLido;
  /** O endereço canônico da Passagem (`mt-14.13-21`). */
  endereco: string;
  intervalo: { inicio: number; fim: number };
  secoes: TrechosDasSecoes;
  /** O grupo expandido por `?grupo=`; nenhum, o painel fechado. */
  grupoAberto?: GrupoDoPainel;
  /** O deslocamento da última página do grupo expandido (`?ate=`). */
  ate?: number;
  /**
   * Plano 03-44: embrulha o corpo do painel (aviso, ir para o grupo, rótulos e grupos) na visão que alterna
   * lista e desenho; o cabeçalho do painel fica fora, acima dos botões. Sem ela, o painel é só a lista.
   */
  envolver?: (corpo: ReactNode) => ReactNode;
}) {
  const base = `/passagem/${endereco}`;
  const todosOsGrupos = montarGrupos(painel, intervalo, secoes);
  // Com `?grupo=`, só aquele grupo fica expandido; os demais seguem fechados, na mesma ordem.
  const grupos = todosOsGrupos;

  if (grupos.length === 0 || painel.total === 0) {
    return (
      <section
        id="painel-de-ligacoes"
        aria-labelledby="painel-titulo"
        data-slot="painel-de-ligacoes"
        className="flex flex-col gap-4"
      >
        <h2 id="painel-titulo" className="text-label text-ink-muted">
          {PASSAGEM.tituloDoPainel}
        </h2>
        <EmptyState
          titulo={PASSAGEM.vazio}
          descricao={PASSAGEM.vazioDescricao}
          acao={
            <Button asChild variant="secondary">
              <Link href="/mapa">{PASSAGEM.vazioAcao}</Link>
            </Button>
          }
        />
      </section>
    );
  }

  const corpo = (
    <>
      {temExtraida(painel) ? null : (
        <StatusMessage tipo="informacao">
          {PASSAGEM.somenteInferidas.replace(/^Aviso\. /, "")}
        </StatusMessage>
      )}

      <nav aria-label={PASSAGEM.irParaOGrupo} data-slot="ir-para-o-grupo">
        <ul className="flex flex-wrap gap-2">
          {grupos.map((g) => (
            <li key={g.chave}>
              <a href={`#grupo-${g.slug}`} className={`${itemDoFiltro} ${livreDoFiltro}`}>
                {g.rotulo} ({g.total})
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <ComoLerOsRotulos />

      <div className="flex flex-col gap-8">
        {grupos.map((g) => (
          <SecaoDoGrupo
            key={g.chave}
            grupo={g}
            base={base}
            aberto={grupoAberto === g.chave}
            ate={grupoAberto === g.chave ? ate : 0}
          />
        ))}
      </div>
    </>
  );

  return (
    <section
      id="painel-de-ligacoes"
      aria-labelledby="painel-titulo"
      data-slot="painel-de-ligacoes"
      className="flex flex-col gap-6"
    >
      <header className="flex flex-col gap-1">
        <h2 id="painel-titulo" className="text-label text-ink-muted">
          {PASSAGEM.tituloDoPainel}
        </h2>
        <p className="text-meta text-ink-muted">{PASSAGEM.ligacoes(painel.total)}</p>
      </header>

      {envolver ? envolver(corpo) : corpo}
    </section>
  );
}

/** A carga das ligações falhou: erro no próprio bloco, com "Tentar de novo" (um link para a mesma página). */
export function ErroDoPainel({ href }: { href: string }) {
  return (
    <section
      id="painel-de-ligacoes"
      aria-labelledby="painel-titulo"
      data-slot="painel-de-ligacoes"
      className="flex flex-col gap-4"
    >
      <h2 id="painel-titulo" className="text-label text-ink-muted">
        {PASSAGEM.tituloDoPainel}
      </h2>
      <StatusMessage
        tipo="erro"
        acao={
          <Button asChild variant="secondary">
            <Link href={href}>{PASSAGEM.erroDeCargaAcao}</Link>
          </Button>
        }
      >
        {PASSAGEM.erroDeCarga.replace(/^Erro\. /, "")}
      </StatusMessage>
    </section>
  );
}
