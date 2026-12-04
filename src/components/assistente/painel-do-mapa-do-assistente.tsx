"use client";

import { Check, ChevronDown } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { item, livre, marcado } from "@/components/acervo/filtro-nivel";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { ComoLerOsRotulos } from "@/components/mapa/como-ler-os-rotulos";
import { LinhaDeLigacao } from "@/components/mapa/linha-de-ligacao";
import type { OrigemDaLigacaoProps } from "@/components/mapa/origem-da-ligacao";
import { VisaoDasLigacoes } from "@/components/mapa/visao-das-ligacoes";
import { Algarismos } from "@/components/ui/algarismos";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { lerMapaDaFonte } from "@/modules/assistente/acao-mapa-do-assistente";
import type { ChaveDeOrigem } from "@/modules/mapa/chaves-de-origem";
import type { EntornoDoNo, IntervaloDoEntorno } from "@/modules/mapa/consultas";
import { paraEndereco } from "@/modules/mapa/endereco-da-passagem";
import { cortarParaDesenho, LIMITE_DO_DESENHO_ESTREITO } from "@/modules/mapa/entorno";
import { ID_DO_CENTRO, type NoDaVisao } from "@/modules/mapa/nos-da-visao";
import { NO } from "@/modules/mapa/textos";
import { decompor, formatarReferencia, LIVROS } from "@/modules/referencias";

// O Mapa ao lado da resposta (planos 04-13b e 04-24b, ASST-05, MAPA-06; UI-SPEC "Layout de /assistente" e "O que o Mapa mostra aqui").
// Lê o entorno da Fonte escolhida pela ação `lerMapaDaFonte` (a mesma consulta do Mapa, pela política de linha do Estudante) e mostra a LISTA
// das Passagens ligadas (a via garantida em qualquer largura); o desenho só abre sob pedido, pelos componentes do Mapa, com no máximo 24 nós
// (a regra do painel de 24 rem). Falha de leitura vira o aviso, nunca tela vazia: a resposta e as Citações valem sem o Mapa.
//
// Uma só marcação para as duas disposições (sem JavaScript escolhendo entre duas renderizações, para não haver descompasso de hidratação): de
// 1024 px em diante o gatilho do `Collapsible` some e o conteúdo é forçado aberto por classe; abaixo, o Mapa nasce FECHADO. O desenho nunca
// abre sozinho: "Ver em lista" é o estado inicial (herdado de `VisaoDasLigacoes`).
//
// Com mais de uma Fonte citada, uma linha de botões "Fonte 1", "Fonte 2"... (`aria-pressed`, 44 px) escolhe a Fonte do Mapa, na ordem em que
// elas aparecem na resposta; o título da Fonte escolhida encabeça o grupo. Uma Fonte por vez: cada escolha lê só o entorno dela.
//
// debt: os títulos de Passagem (seção de Robertson) não vêm da ação e ficam fora da lista.

/** A Fonte que o Mapa mostra: o slug vai à ação de leitura (validado lá) e o título só encabeça o grupo, como texto React. */
export type FonteDoMapa = { slug: string; titulo: string };

/** As Fontes citadas na resposta, SEM repetir, na ordem em que aparecem (a de cada primeira Citação). */
export function fontesCitadas(
  afirmacoes: readonly { citacoes: readonly { fonteSlug: string; fonteTitulo: string }[] }[],
): FonteDoMapa[] {
  const vistas = new Set<string>();
  const fontes: FonteDoMapa[] = [];
  for (const afirmacao of afirmacoes) {
    for (const citacao of afirmacao.citacoes) {
      if (vistas.has(citacao.fonteSlug)) continue;
      vistas.add(citacao.fonteSlug);
      fontes.push({ slug: citacao.fonteSlug, titulo: citacao.fonteTitulo });
    }
  }
  return fontes;
}

type Leitura =
  | { fase: "carregando" }
  | { fase: "falha" }
  | { fase: "pronta"; entorno: EntornoDoNo };

// A lista do Mapa daria um `Link` com `?ate=` para a próxima página: aqui a URL nunca ganha parâmetro. O que falta tem um link para a Fonte no Mapa.
function referenciaDoIntervalo(inicio: number, fim: number): string {
  const a = decompor(inicio);
  const b = decompor(fim);
  const livro = LIVROS.find((l) => l.numero === a.livro);
  if (!livro) return `${inicio}-${fim}`;
  const ponto = (c: number, v: number) => `${c}:${v}`;
  let texto = `${livro.nome} ${ponto(a.capitulo, a.versiculo)}`;
  if (fim !== inicio) {
    if (b.livro !== a.livro)
      texto += ` a ${LIVROS.find((l) => l.numero === b.livro)?.nome ?? ""} ${ponto(b.capitulo, b.versiculo)}`;
    else if (b.capitulo === a.capitulo) texto += `-${b.versiculo}`;
    else texto += `-${ponto(b.capitulo, b.versiculo)}`;
  }
  try {
    return formatarReferencia(texto);
  } catch {
    return texto;
  }
}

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

const nomeDoEvangelho = (livro: number) =>
  LIVROS.find((l) => l.numero === livro)?.nome ?? String(livro);

/** Os vizinhos do entorno da Fonte, na ordem canônica do texto: uma Passagem por intervalo ligado (a mesma forma do nó do Mapa). */
function nosDoEntorno(entorno: EntornoDoNo): NoDaVisao[] {
  return entorno.evangelhos.flatMap((g) =>
    g.intervalos.flatMap((i) => {
      const chip = origemDoIntervalo(i);
      if (!chip) return [];
      const endereco = paraEndereco(i.inicio, i.fim) ?? paraEndereco(i.inicio, i.inicio);
      return [
        {
          id: `p-${i.inicio}-${i.fim}`,
          rotulo: referenciaDoIntervalo(i.inicio, i.fim),
          setor: "paralela",
          tipoLegivel: "Passagem",
          grupo: nomeDoEvangelho(g.livro),
          origem: i.origem,
          votos: null,
          chave: i.inicio,
          href: endereco ? `/passagem/${endereco}` : "/mapa",
          chip,
        } satisfies NoDaVisao,
      ];
    }),
  );
}

export function PainelDoMapaDoAssistente({ fontes }: { fontes: readonly FonteDoMapa[] }) {
  const [leitura, setLeitura] = useState<Leitura>({ fase: "carregando" });
  const [indice, setIndice] = useState(0);
  // O índice nunca passa do que há (a lista pode encolher entre duas respostas sem que o painel seja remontado).
  const fonte = fontes[Math.min(indice, fontes.length - 1)];
  const fonteSlug = fonte?.slug ?? "";
  const fonteTitulo = fonte?.titulo ?? "";

  useEffect(() => {
    if (fonteSlug === "") return;
    let atual = true;
    setLeitura({ fase: "carregando" });
    void (async () => {
      let entorno: EntornoDoNo | null = null;
      try {
        entorno = await lerMapaDaFonte(fonteSlug);
      } catch {
        entorno = null;
      }
      if (atual) setLeitura(entorno ? { fase: "pronta", entorno } : { fase: "falha" });
    })();
    return () => {
      atual = false;
    };
  }, [fonteSlug]);

  const nos = leitura.fase === "pronta" ? nosDoEntorno(leitura.entorno) : [];
  const total = leitura.fase === "pronta" ? leitura.entorno.total : null;
  const gatilho =
    total === null
      ? "Mapa do assunto"
      : `Mapa do assunto · ${total} ${total === 1 ? "ligação" : "ligações"}`;

  return (
    <section data-slot="mapa-do-assistente" aria-labelledby="titulo-do-mapa-do-assistente">
      <Collapsible className="group/mapa flex flex-col gap-4">
        <h2 id="titulo-do-mapa-do-assistente" className="text-label">
          {/* Até 1023 px o título é o gatilho do Collapsible (fechado por padrão); de 1024 px em diante é só o título, e o conteúdo fica aberto. */}
          <CollapsibleTrigger className="text-label flex min-h-11 w-full items-center justify-between gap-2 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring lg:hidden">
            <span>
              <Algarismos>{gatilho}</Algarismos>
            </span>
            <ChevronDown
              aria-hidden="true"
              strokeWidth={1.5}
              className="size-5 shrink-0 transition-transform group-data-[state=open]/mapa:rotate-180"
            />
          </CollapsibleTrigger>
          <span className="hidden lg:inline">Mapa do assunto</span>
        </h2>
        <CollapsibleContent
          forceMount
          className="flex flex-col gap-4 data-[state=closed]:hidden lg:data-[state=closed]:flex!"
        >
          <p className="text-meta text-ink-muted">
            Ligações das Fontes citadas na resposta. Cada ligação diz de onde vem e se uma pessoa a
            revisou.
          </p>
          {fontes.length > 1 ? (
            // biome-ignore lint/a11y/useSemanticElements: `role="group"` com `aria-label`, como os botões de visão do Mapa; um `fieldset` traria moldura e `legend`.
            <div role="group" aria-label="Fonte do Mapa" className="flex flex-wrap gap-2">
              {fontes.map((f, i) => {
                const escolhida = i === Math.min(indice, fontes.length - 1);
                return (
                  <button
                    key={f.slug}
                    type="button"
                    aria-pressed={escolhida}
                    onClick={() => setIndice(i)}
                    className={`${item} ${escolhida ? marcado : livre}`}
                  >
                    {escolhida ? (
                      <Check aria-hidden="true" strokeWidth={2} className="size-3 shrink-0" />
                    ) : null}
                    {`Fonte ${i + 1}`}
                  </button>
                );
              })}
            </div>
          ) : null}
          {leitura.fase === "carregando" ? (
            <p role="status" className="text-ui text-ink-muted">
              Carregando o Mapa…
            </p>
          ) : null}
          {leitura.fase === "falha" ? (
            <StatusMessage tipo="aviso">
              Não foi possível mostrar o Mapa agora. A resposta e as Citações continuam valendo.
            </StatusMessage>
          ) : null}
          {leitura.fase === "pronta" ? (
            <div className="flex flex-col gap-4">
              <h3 className="text-heading text-balance [overflow-wrap:anywhere]">{fonteTitulo}</h3>
              {nos.length === 0 ? (
                <EmptyState titulo={NO.vazio} descricao={NO.vazioDescricao} />
              ) : (
                <VisaoDasLigacoes
                  centro={{ id: ID_DO_CENTRO, rotulo: leitura.entorno.nome, tipo: "fonte" }}
                  nos={cortarParaDesenho(nos, LIMITE_DO_DESENHO_ESTREITO).nos}
                  nivelDoTitulo={3}
                >
                  <ul data-slot="lista-do-mapa-do-assistente">
                    {nos.map((no) => (
                      <LinhaDeLigacao
                        key={no.id}
                        titulo={no.rotulo}
                        href={no.href}
                        origem={no.chip}
                      />
                    ))}
                  </ul>
                </VisaoDasLigacoes>
              )}
              {leitura.entorno.restante > 0 ? (
                <Link
                  href={`/mapa/no/fonte/${fonteSlug}`}
                  className="text-ui inline-flex min-h-11 items-center self-start rounded-sm font-semibold text-ink underline underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  {`Ver as ${leitura.entorno.total} ligações no Mapa`}
                </Link>
              ) : null}
              <ComoLerOsRotulos />
            </div>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
