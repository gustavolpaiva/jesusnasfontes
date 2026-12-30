import Link from "next/link";
import { ESTUDOS_DO_TEMA } from "./textos";
import type { EstudoDoTema } from "./tipos";

// Os Estudos do Tema, em ordem. O aviso de conta vem ANTES da lista: quem clica sem conta cai na entrada, e o aviso
// diz isso antes do clique. Estudo ausente do banco simplesmente não chega aqui.

function meta(estudo: EstudoDoTema): string {
  const partes: string[] = [];
  const referencias = estudo.passagens.map((p) => p.referenciaTexto).join("; ");
  if (referencias) partes.push(referencias);
  if (estudo.minutos !== null) {
    partes.push(`cerca de ${estudo.minutos} ${estudo.minutos === 1 ? "minuto" : "minutos"}`);
  }
  return partes.join(" · ");
}

export function EstudosDoTema({ estudos }: { estudos: readonly EstudoDoTema[] }) {
  if (estudos.length === 0) return null;
  return (
    <section aria-labelledby="estudos-titulo" className="flex flex-col gap-4">
      <h2 id="estudos-titulo" className="text-heading">
        {ESTUDOS_DO_TEMA.titulo}
      </h2>
      <p className="text-meta text-ink-muted">{ESTUDOS_DO_TEMA.aviso}</p>
      <ol data-slot="estudos-do-tema" className="divide-y divide-rule border-y border-rule">
        {estudos.map((e) => (
          <li key={e.slug}>
            <Link
              href={`/estudos/${e.slug}`}
              data-slot="estudo-do-tema"
              className="flex min-h-11 flex-col gap-1 py-4 no-underline hover:bg-paper-soft"
            >
              <span className="text-ui font-semibold [overflow-wrap:anywhere]">
                {`${e.ordem}. ${e.titulo}`}
              </span>
              {meta(e) ? <span className="text-meta text-ink-muted">{meta(e)}</span> : null}
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
