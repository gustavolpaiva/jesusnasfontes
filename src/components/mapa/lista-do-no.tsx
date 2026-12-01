import Link from "next/link";
import { EmptyState } from "@/components/estado/empty-state";
import { LinhaDeLigacao, type LinhaDeLigacaoProps } from "@/components/mapa/linha-de-ligacao";
import type { OrigemDaLigacaoProps } from "@/components/mapa/origem-da-ligacao";
import { Algarismos } from "@/components/ui/algarismos";
import { Button } from "@/components/ui/button";
import { referenciaDaPassagem } from "@/modules/acervo/citacoes";
import type { ChaveDeOrigem } from "@/modules/mapa/chaves-de-origem";
import type { EntornoDoNo, IntervaloDoEntorno } from "@/modules/mapa/consultas";
import { paraEndereco } from "@/modules/mapa/endereco-da-passagem";
import type { NoDaVisao } from "@/modules/mapa/nos-da-visao";
import { ROTULO_TITULO_PROPOSTO_POR_IA } from "@/modules/mapa/rotulos";
import { NO } from "@/modules/mapa/textos";
import { LIVROS } from "@/modules/referencias";

// A lista do entorno de um nó (UI-SPEC tela 5, MAPA-05, MAPA-06): a visão padrão em qualquer
// largura. As Passagens ligadas vêm agrupadas por evangelho na ordem canônica (Mateus, Marcos,
// Lucas, João), cada grupo com `h2` de Rótulo e a contagem TOTAL do evangelho (não a da página);
// cada linha é uma `LinhaDeLigacao` com a Passagem por extenso como link para `/passagem/{ref}`, o
// título da Passagem em meta quando há seção que coincide, e o `OrigemDaLigacao`. Versículos
// contíguos já chegam como um intervalo da consulta (plano 03-33). 40 por vez, com "Mostrar mais
// {m}" (m é o que falta, no máximo 40; link com `?ate=`, `scroll={false}`) — servidor puro, sem JavaScript. Referência e título são
// dado não confiável: entram como texto React, nunca HTML. Nó sem Ligação visível (Pessoa, Lugar ou
// Fonte) mostra o estado vazio honesto com a saída para o Mapa; o Tema sem Ligação visível não
// chega aqui (a rota responde 404 antes).

function origemDoIntervalo(i: IntervaloDoEntorno): OrigemDaLigacaoProps | null {
  // A Ligação removida nunca chega ao Estudante (a política de linha a esconde); se chegar, não é mostrada.
  if (i.estadoRevisao === "removida") return null;
  // D-16: a Citação do Estudo só revisada por IA NUNCA leva "Extraída": leva o rótulo da D-25.
  if (i.situacao === "revisada_por_ia") {
    return { origem: "extraida", chave: i.chave as ChaveDeOrigem, estado: "revisada_por_ia" };
  }
  return {
    origem: i.origem,
    chave: i.chave as ChaveDeOrigem,
    estado: i.estadoRevisao,
    revisadaEm: i.revisadaEm,
  };
}

function itemDoIntervalo(i: IntervaloDoEntorno, titulos: ReadonlyMap<string, string>) {
  const origem = origemDoIntervalo(i);
  if (!origem) return null;
  // O intervalo nunca cruza livro (o agrupador quebra nele); se cruzar, o endereço fica pela ponta
  // de início, nunca sem destino.
  const endereco = paraEndereco(i.inicio, i.fim) ?? paraEndereco(i.inicio, i.inicio);
  const item: LinhaDeLigacaoProps = {
    titulo: referenciaDaPassagem(i.inicio, i.fim),
    href: endereco ? `/passagem/${endereco}` : "/mapa",
    origem,
  };
  const tituloDaPassagem = titulos.get(`${i.inicio}:${i.fim}`);
  // O título vem da seção de Robertson transcrita por IA (D-34): leva a marca de IA como em toda tela que o mostra, qualquer que seja a origem da Ligação.
  if (tituloDaPassagem) item.meta = `${tituloDaPassagem} ${ROTULO_TITULO_PROPOSTO_POR_IA}`;
  return item;
}

const nomeDoEvangelho = (livro: number) =>
  LIVROS.find((l) => l.numero === livro)?.nome ?? String(livro);

/**
 * Os vizinhos do desenho do nó (plano 03-44): uma Passagem por intervalo ligado, com o par de origem e o
 * link da lista, agrupada pelo evangelho. O id carrega o intervalo em largura fixa, então a ordem estável
 * por id do layout é a ordem canônica do texto; a prioridade do corte é a da origem (extraída primeiro) e,
 * no empate, a ordem do texto. Recebe o entorno COMPLETO (todas as páginas lidas), não só a página aberta.
 */
export function nosDoDesenhoDoNo(
  entorno: EntornoDoNo,
  titulos: ReadonlyMap<string, string>,
): NoDaVisao[] {
  return entorno.evangelhos.flatMap((g) =>
    g.intervalos.flatMap((i) => {
      const item = itemDoIntervalo(i, titulos);
      const origem = origemDoIntervalo(i);
      if (!item || !origem) return [];
      const no: NoDaVisao = {
        id: `p-${i.inicio}-${i.fim}`,
        rotulo: item.titulo,
        setor: "paralela",
        tipoLegivel: "Passagem",
        grupo: nomeDoEvangelho(g.livro),
        origem: i.origem,
        votos: null,
        chave: i.inicio,
        href: item.href,
        chip: origem,
      };
      if (item.meta) no.meta = item.meta;
      return [no];
    }),
  );
}

const CLASSE_DO_LINK =
  "text-ui inline-flex min-h-11 items-center self-start rounded-sm font-semibold text-ink underline underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

export function ListaDoNo({
  entorno,
  titulos,
  caminho,
}: {
  entorno: EntornoDoNo;
  /** Título da Passagem por `${inicio}:${fim}` (a seção de Robertson que coincide), quando há. */
  titulos: ReadonlyMap<string, string>;
  /** O caminho da página, sem parâmetros (base do `?ate=`). */
  caminho: string;
}) {
  if (entorno.total === 0) {
    return (
      <EmptyState
        titulo={NO.vazio}
        descricao={NO.vazioDescricao}
        acao={
          <Button asChild variant="secondary">
            <Link href="/mapa">{NO.vazioAcao}</Link>
          </Button>
        }
      />
    );
  }
  return (
    <div data-slot="lista-do-no" className="flex flex-col gap-8">
      {entorno.evangelhos.map((g) => (
        <section key={g.livro} className="flex flex-col gap-1">
          <h2 className="text-label">
            {nomeDoEvangelho(g.livro)}{" "}
            <span className="text-ink-muted">
              (<Algarismos>{g.total}</Algarismos>)
            </span>
          </h2>
          <ul>
            {g.intervalos.flatMap((i) => {
              const item = itemDoIntervalo(i, titulos);
              if (!item) return [];
              const chave = `${i.inicio}-${i.fim}-${i.origem}-${i.chave}-${i.estadoRevisao}-${i.revisadaEm?.toISOString() ?? ""}`;
              return [<LinhaDeLigacao key={chave} {...item} />];
            })}
          </ul>
        </section>
      ))}
      {entorno.proximo !== null ? (
        <Link href={`${caminho}?ate=${entorno.proximo}`} scroll={false} className={CLASSE_DO_LINK}>
          {NO.mostrarMais(entorno.restante)}
        </Link>
      ) : null}
    </div>
  );
}
