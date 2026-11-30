import Link from "next/link";
import { LinhaDeLigacao, type LinhaDeLigacaoProps } from "@/components/mapa/linha-de-ligacao";
import { PASSAGEM } from "@/modules/mapa/textos";

// Grupo de ligações (UI-SPEC "Componentes próprios novos"): uma section com o h2 do Rótulo mais
// a contagem, a frase de natureza em meta, as cinco primeiras linhas e o link "Mostrar todas as
// {n} {grupo}" (link com ?grupo=, não botão) quando há mais. O grupo vazio não renderiza nada —
// não deixa título solto. O rótulo e a natureza vêm das constantes de textos.ts; o grupo de
// Referências cruzadas nunca recebe a palavra "Paralela" (D-13, D-34).

export type ItemDeLigacao = LinhaDeLigacaoProps & { id: string };

const LIMITE_VISIVEL = 5;

export function GrupoDeLigacoes({
  rotulo,
  natureza,
  linhas,
  hrefTodas,
}: {
  /** O nome do grupo ("Paralelas", "Referências cruzadas", ...), de PASSAGEM.grupos. */
  rotulo: string;
  /** A frase que diz a natureza do grupo, de PASSAGEM.natureza. */
  natureza: string;
  linhas: ItemDeLigacao[];
  /** O endereço da visão completa do grupo (com ?grupo=). */
  hrefTodas: string;
}) {
  if (linhas.length === 0) return null;
  const visiveis = linhas.slice(0, LIMITE_VISIVEL);
  return (
    <section data-slot="grupo-de-ligacoes" className="flex flex-col gap-1">
      <h2 className="text-heading text-balance [overflow-wrap:anywhere]">
        {rotulo} <span className="text-ink-muted">({linhas.length})</span>
      </h2>
      <p className="text-meta text-ink-muted">{natureza}</p>
      <ul>
        {visiveis.map(({ id, ...linha }) => (
          <LinhaDeLigacao key={id} {...linha} />
        ))}
      </ul>
      {linhas.length > visiveis.length ? (
        <Link
          href={hrefTodas}
          className="text-ui inline-flex min-h-11 items-center self-start rounded-sm font-semibold text-ink underline underline-offset-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {PASSAGEM.mostrarTodas(linhas.length, rotulo)}
        </Link>
      ) : null}
    </section>
  );
}
