import { ChevronDown } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { GLOSSARIO } from "./textos";
import type { EntradaDoGlossario } from "./tipos";

// Glossário do Tema: dois grupos recolhidos. Palavra = tem transliteração; testemunho ou edição = não tem. A ordem é a
// de leitura do Tema (a em que a entrada chega), nunca alfabética. Sem link para a Fonte: a página pública não linka o
// Acervo (O5); o link leva à nota em que o termo aparece, e a nota mostra a Fonte.

function Verbete({ entrada }: { entrada: EntradaDoGlossario }) {
  return (
    <div data-slot="glossario-verbete" className="flex flex-col gap-1">
      <dt>
        {entrada.transliteracao !== null ? (
          <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span lang="grc" translate="no" className="grego text-leitura [overflow-wrap:anywhere]">
              {entrada.termo}
            </span>
            <span lang="grc-Latn" translate="no" className="text-meta text-ink-muted">
              {entrada.transliteracao}
            </span>
          </span>
        ) : (
          <span className="text-ui font-semibold [overflow-wrap:anywhere]">{entrada.termo}</span>
        )}
      </dt>
      <dd lang="pt-BR" className="text-leitura max-w-[calc(25.5*var(--text-leitura))]">
        {entrada.definicao}
      </dd>
      {entrada.notaId ? (
        <dd>
          <a
            href={`#nota-${entrada.notaId}`}
            className="text-ui inline-flex min-h-11 items-center underline underline-offset-[3px]"
          >
            {GLOSSARIO.verANota}
          </a>
        </dd>
      ) : null}
    </div>
  );
}

function Grupo({
  rotulo,
  entradas,
  aberto,
}: {
  rotulo: string;
  entradas: readonly EntradaDoGlossario[];
  aberto: boolean;
}) {
  if (entradas.length === 0) return null;
  return (
    <Collapsible defaultOpen={aberto} className="flex flex-col gap-2">
      <h3>
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="text-ui group flex min-h-11 items-center gap-2 rounded-sm text-left hover:bg-paper-soft"
          >
            {`${rotulo} · ${entradas.length}`}
            <ChevronDown
              aria-hidden="true"
              strokeWidth={1.5}
              className="size-5 shrink-0 transition-transform group-data-[state=open]:rotate-180"
            />
          </button>
        </CollapsibleTrigger>
      </h3>
      <CollapsibleContent>
        <dl data-slot="glossario-lista" className="flex flex-col gap-4 pb-2">
          {entradas.map((e) => (
            <Verbete key={`${e.termo}-${e.notaId ?? ""}`} entrada={e} />
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function Glossario({
  entradas,
  abertoDeInicio = false,
}: {
  entradas: readonly EntradaDoGlossario[];
  abertoDeInicio?: boolean;
}) {
  if (entradas.length === 0) return null;
  const palavras = entradas.filter((e) => e.transliteracao !== null);
  const outros = entradas.filter((e) => e.transliteracao === null);
  return (
    <section
      aria-labelledby="glossario-titulo"
      data-slot="glossario"
      className="flex flex-col gap-4"
    >
      <h2 id="glossario-titulo" className="text-heading">
        {GLOSSARIO.titulo}
      </h2>
      <Grupo rotulo={GLOSSARIO.palavras} entradas={palavras} aberto={abertoDeInicio} />
      <Grupo rotulo={GLOSSARIO.testemunhosEEdicoes} entradas={outros} aberto={abertoDeInicio} />
    </section>
  );
}
