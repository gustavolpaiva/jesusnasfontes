import { ArrowRight, ChevronDown } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Nota } from "./nota";
import { CAMINHO_DO_TEMA, NOTAS_NO_ESTUDO } from "./textos";
import type { NotaLida } from "./tipos";

// O bloco de notas dentro do Estudo (D7-07). Componente puro: quem monta a página lê as notas dos intervalos da
// Passagem e passa a lista. Sem nota, devolve `null`: nenhum nó no DOM, nem espaço. Fechado por padrão: quem não abre
// não lê uma palavra a mais. Fica antes do corpo do Estudo e nunca dentro dele, para o aparato não se misturar à reflexão.

export function NotasDaPassagem({
  notas,
  abertoDeInicio = false,
}: {
  notas: readonly NotaLida[];
  abertoDeInicio?: boolean;
}) {
  if (notas.length === 0) return null;
  return (
    <section
      aria-labelledby="notas-do-estudo-titulo"
      data-slot="notas-da-passagem"
      className="flex flex-col gap-4"
    >
      <h2 id="notas-do-estudo-titulo" className="text-label text-ink-muted">
        {NOTAS_NO_ESTUDO.titulo}
      </h2>
      <Collapsible defaultOpen={abertoDeInicio} className="flex flex-col gap-4">
        <CollapsibleTrigger asChild>
          <Button variant="ghost" className="group -ml-4 w-fit">
            {`${NOTAS_NO_ESTUDO.titulo} · ${notas.length}`}
            <ChevronDown
              aria-hidden="true"
              strokeWidth={1.5}
              className="transition-transform group-data-[state=open]:rotate-180"
            />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="flex flex-col gap-4">
          <p className="text-meta text-ink-muted">{NOTAS_NO_ESTUDO.separacao}</p>
          <ul data-slot="notas-do-estudo">
            {notas.map((nota) => (
              <Nota key={nota.id} nota={nota} contexto="estudo" />
            ))}
          </ul>
          <Link
            href={CAMINHO_DO_TEMA}
            className="text-ui inline-flex min-h-11 items-center gap-2 underline underline-offset-[3px]"
          >
            {NOTAS_NO_ESTUDO.verOTema}
            <ArrowRight aria-hidden="true" strokeWidth={1.5} className="size-5 shrink-0" />
          </Link>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
