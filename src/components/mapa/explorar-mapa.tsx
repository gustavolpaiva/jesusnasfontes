import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { NoParaExplorar, TipoDeExplorar } from "@/modules/mapa/consultas";
import { RESULTADO } from "@/modules/mapa/textos";

// "Explorar o Mapa" (UI-SPEC tela 2, MAPA-05, D-20): para quem chega sem uma palavra, até três listas FECHADAS (Pessoas,
// Lugares, Temas) de nós em ordem alfabética em português (a ordem vem da consulta, `localeCompare("pt-BR")`). Cada
// nome é um link de 44 px para `/mapa/no/{tipo}/{id}` e, em meta, "{n} Passagens". Lista vazia não vira
// `Collapsible` que abre vazio: o gatilho nem existe (Tema só aparece com ligação visível, e a consulta já o garante).
// Uma coluna até 767 px e duas de 768 px em diante. O nome em português vem do banco como dado não confiável: só
// texto React. O rótulo do método `METODOS.nome` (D-36) NÃO repete em cada linha: é do nó (plano 03-42). Sem datas, sem
// coordenadas. Servidor puro: o único JavaScript de cliente é o do `Collapsible`.

export type ListasParaExplorar = {
  pessoa: readonly NoParaExplorar[];
  lugar: readonly NoParaExplorar[];
  tema: readonly NoParaExplorar[];
};

const GRUPOS: { tipo: TipoDeExplorar; gatilho: (n: number) => string }[] = [
  { tipo: "pessoa", gatilho: RESULTADO.pessoas },
  { tipo: "lugar", gatilho: RESULTADO.lugares },
  { tipo: "tema", gatilho: RESULTADO.temas },
];

export function ExplorarMapa({ listas }: { listas: ListasParaExplorar }) {
  const presentes = GRUPOS.filter((g) => listas[g.tipo].length > 0);
  if (presentes.length === 0) return null;
  return (
    <section
      data-slot="explorar-mapa"
      aria-labelledby="explorar-titulo"
      className="flex flex-col gap-2"
    >
      <h2 id="explorar-titulo" className="text-label text-ink-muted">
        {RESULTADO.explorar}
      </h2>
      <div className="flex flex-col">
        {presentes.map(({ tipo, gatilho }) => (
          <Collapsible
            key={tipo}
            data-slot="explorar-grupo"
            data-tipo={tipo}
            className="border-b border-rule last:border-b-0"
          >
            <CollapsibleTrigger asChild>
              <Button
                variant="ghost"
                className="group min-h-14 w-full justify-between rounded-none px-0"
              >
                {gatilho(listas[tipo].length)}
                <ChevronDown
                  aria-hidden="true"
                  strokeWidth={1.5}
                  className="transition-transform group-data-[state=open]:rotate-180"
                />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul className="grid grid-cols-1 gap-x-8 pb-3 md:grid-cols-2">
                {listas[tipo].map((no) => (
                  <li
                    key={no.id}
                    data-slot="explorar-no"
                    className="relative flex min-h-16 flex-col justify-center border-b border-rule py-2 transition-colors duration-150 hover:bg-paper-soft has-[a:focus-visible]:bg-paper-soft"
                  >
                    <Link
                      href={`/mapa/no/${tipo}/${encodeURIComponent(no.id)}`}
                      className="text-ui flex min-h-11 items-center rounded-sm py-1 font-semibold text-ink no-underline [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    >
                      {no.nome}
                    </Link>
                    <span className="text-meta pb-1 text-ink-muted">
                      {RESULTADO.passagens(no.passagens)}
                    </span>
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        ))}
      </div>
    </section>
  );
}
