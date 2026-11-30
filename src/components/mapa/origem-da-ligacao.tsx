import { Check } from "lucide-react";
import { RotuloRevisadaPorIa } from "@/components/acervo/rotulo-revisada-por-ia";
import { dataCurta } from "@/modules/acervo/painel-fichas";
import { CHAVES_DE_ORIGEM, type ChaveDeOrigem } from "@/modules/mapa/chaves-de-origem";
import {
  ROTULO_ESTADO_NAO_REVISADA,
  rotuloDeEstadoCorrigida,
  rotuloDeEstadoRevisada,
  rotuloDeOrigem,
} from "@/modules/mapa/rotulos";

// O par visual da Ligação (UI-SPEC "Origem da Ligação"; MAPA-08, D-04, D-16), na mesma família do
// par Nível + Grau da Fase 2: a ORIGEM se lê pela forma do contorno (sólido de 1 px = extraída,
// tracejado = inferida) e o ESTADO pelo preenchimento em --paper-soft, sempre com a palavra —
// cor nunca é o único sinal e a captura em escala de cinza separa os cinco casos. Só <span>: o
// par vive dentro de linhas e itens de lista (a regra de HTML válido da Fase 2). As duas partes
// quebram uma abaixo da outra quando não cabem (flex-wrap, folga de 4 px), cada uma com
// whitespace-normal, max-width 100% e overflow-wrap anywhere. Todo texto vem das constantes de
// rotulos.ts; nenhuma cor nova, nenhum token novo; a rubrica fica fora dos chips.

/** O estado de revisão da Ligação (D-04, D-06); a removida nunca aparece ao Estudante. */
export type SituacaoDaLigacao = "nao_revisada" | "confirmada" | "corrigida" | "revisada_por_ia";

export type OrigemDaLigacaoProps = {
  /** A forma da Ligação; tem de casar com a da chave (a carga garante, o tipo declara). */
  origem: "extraida" | "inferida";
  /** A chave gravada em `conjunto_ou_metodo` (lista fechada de chaves-de-origem.ts). */
  chave: ChaveDeOrigem;
  estado: SituacaoDaLigacao;
  /** A data da revisão do Admin — metadado nosso, a única data da fase (MAPA-11, D-08). */
  revisadaEm?: Date | string | null;
};

// O molde de uma parte do par: canto de 2 px, quebra em quantas linhas precisar dentro de 320 px.
const PARTE =
  "text-label inline-flex w-fit max-w-full items-center gap-1 rounded-sm px-2 py-1 whitespace-normal [overflow-wrap:anywhere]";

export function OrigemDaLigacao({ origem, chave, estado, revisadaEm }: OrigemDaLigacaoProps) {
  // D-16: a Citação do Estudo só revisada por IA NUNCA leva "Extraída": leva o rótulo exato da
  // Fase 2 (D-25), tracejado e sem check — "verificada" não aparece.
  if (estado === "revisada_por_ia") {
    return (
      <span data-slot="origem-da-ligacao" className="inline-flex max-w-full flex-wrap gap-1">
        <RotuloRevisadaPorIa />
      </span>
    );
  }
  const entrada = CHAVES_DE_ORIGEM[chave];
  if (origem === "extraida") {
    // A Ligação extraída é uma parte só: a parte de estado só existe na inferida (UI-SPEC).
    return (
      <span data-slot="origem-da-ligacao" className="inline-flex max-w-full flex-wrap gap-1">
        <span data-slot="parte-origem" className={`${PARTE} border border-ink text-ink`}>
          {rotuloDeOrigem({ origem: "extraida", conjunto: entrada.rotulo })}
        </span>
      </span>
    );
  }
  return (
    <span data-slot="origem-da-ligacao" className="inline-flex max-w-full flex-wrap gap-1">
      <span
        data-slot="parte-origem"
        className={`${PARTE} border border-dashed border-ink-muted text-ink`}
      >
        {rotuloDeOrigem({ origem: "inferida", metodo: entrada.rotulo })}
      </span>
      <span data-slot="parte-estado" className={`${PARTE} bg-paper-soft text-ink`}>
        <TextoDoEstado estado={estado} revisadaEm={revisadaEm} />
      </span>
    </span>
  );
}

function TextoDoEstado({
  estado,
  revisadaEm,
}: {
  estado: SituacaoDaLigacao;
  revisadaEm?: Date | string | null;
}) {
  if (estado === "nao_revisada" || estado === "revisada_por_ia") {
    return <>{ROTULO_ESTADO_NAO_REVISADA}</>;
  }
  // Revisada sem a data da revisão afirmaria o que não se sabe: falha alto, como a chave.
  if (!revisadaEm) throw new Error("Ligação revisada sem a data da revisão");
  const data = dataCurta(revisadaEm);
  return (
    <>
      <Check aria-hidden="true" strokeWidth={2} className="size-3.5 shrink-0" />
      {estado === "confirmada" ? rotuloDeEstadoRevisada(data) : rotuloDeEstadoCorrigida(data)}
    </>
  );
}
