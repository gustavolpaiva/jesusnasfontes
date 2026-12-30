import { SeloNivel } from "@/components/acervo/selo-nivel";
import { FONTES_DO_TEMA } from "./textos";
import type { FonteDoTema } from "./tipos";

// As Fontes citadas nas notas do Tema. Sem link: a ficha mora no Acervo, que pede conta.

export function FontesDoTema({ fontes }: { fontes: readonly FonteDoTema[] }) {
  if (fontes.length === 0) return null;
  return (
    <section
      aria-labelledby="fontes-titulo"
      data-slot="fontes-do-tema"
      className="flex flex-col gap-4"
    >
      <h2 id="fontes-titulo" className="text-heading">
        {FONTES_DO_TEMA.titulo}
      </h2>
      <ul className="divide-y divide-rule border-y border-rule">
        {fontes.map((f) => (
          <li key={f.slug} className="flex flex-col items-start gap-2 py-4">
            <SeloNivel nivel={f.nivel} className="whitespace-normal" />
            <p className="text-ui font-semibold [overflow-wrap:anywhere]">
              {f.autor ? `${f.autor}, ` : ""}
              <em>{f.titulo}</em>
            </p>
            {f.edicaoConsultada ? (
              <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
                {FONTES_DO_TEMA.edicaoConsultada}
                {f.edicaoConsultada}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      <p className="text-meta text-ink-muted">{FONTES_DO_TEMA.ficha}</p>
    </section>
  );
}
