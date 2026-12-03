import Link from "next/link";
import { ParagrafoFonte } from "@/components/acervo/paragrafo-fonte";
import { SeloNivel } from "@/components/acervo/selo-nivel";
import type { CitacaoExibida } from "@/modules/assistente/contrato";

// A Citação logo abaixo de uma afirmação (plano 04-13b, UI-SPEC "Resposta", itens 4 e 5; ASST-02, D-25, T-04-28): o parágrafo da Fonte,
// INTEIRO e no idioma original, pelo `ParagrafoFonte` (texto de terceiros, só texto React escapado, nunca marcação), com o título da
// Fonte como link para o parágrafo no Acervo e o selo de Nível. Tudo que identifica a Fonte vem do banco (`CitacaoExibida`); nenhum campo
// vem do texto do modelo. O resumo em português auxiliar não existe neste tipo: ele serve ao validador, não ao Estudante.
//
// O aviso de tradução do Acervo NÃO entra aqui: ele diz que "a tradução foi feita por nós", e o parágrafo mostrado é o ORIGINAL em inglês,
// não uma tradução nossa; o aviso seria falso.

/** O que sobra do identificador depois do prefixo `{slug-da-fonte}/` (a forma que a carga do Acervo grava), ou `null`. */
function aposOSlug(id: string | null, slug: string): string | null {
  const prefixo = `${slug}/`;
  if (id === null || !id.startsWith(prefixo)) return null;
  const resto = id.slice(prefixo.length);
  return resto === "" ? null : resto;
}

/** Referência do parágrafo (`ref`) e endereço dele no Acervo; sem a forma da carga, o link leva à Fonte inteira. */
function enderecoDaCitacao(c: CitacaoExibida): { ref: string | null; href: string } {
  const base = `/acervo/${c.fonteSlug}`;
  if (c.tipo !== "paragrafo") return { ref: null, href: base };
  const secao = aposOSlug(c.secaoId, c.fonteSlug);
  const ref = aposOSlug(c.paragrafoId, c.fonteSlug);
  if (secao === null || ref === null) return { ref: null, href: base };
  return { ref, href: `${base}/${secao}#p-${ref}` };
}

export function CitacaoDoAssistente({ citacao }: { citacao: CitacaoExibida }) {
  const { ref, href } = enderecoDaCitacao(citacao);
  const idioma = citacao.idioma.toLowerCase().startsWith("pt") ? "pt" : "en";
  return (
    <div data-slot="citacao-do-assistente" className="mt-3 flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-label text-ink-muted">Citação</span>
        <Link
          href={href}
          className="text-ui inline-flex min-h-11 items-center rounded-sm font-semibold text-ink underline underline-offset-[3px] [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {citacao.fonteTitulo}
        </Link>
        <SeloNivel nivel={citacao.nivel} />
      </div>
      {/* O parágrafo no idioma da Fonte, sem tradução automática do navegador e sem itálico; o filete de 2 px é forma, não cor. */}
      <div
        translate="no"
        className="border-l-2 border-ink pl-3 [overflow-wrap:anywhere] not-italic"
      >
        {ref !== null ? (
          <ParagrafoFonte
            id={citacao.paragrafoId}
            ref_={ref}
            texto={citacao.texto}
            idioma={idioma}
          />
        ) : (
          <p lang={idioma} className="text-leitura">
            {citacao.texto}
          </p>
        )}
      </div>
    </div>
  );
}
