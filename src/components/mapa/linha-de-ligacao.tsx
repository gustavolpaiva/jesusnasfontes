import Link from "next/link";
import { OrigemDaLigacao, type OrigemDaLigacaoProps } from "@/components/mapa/origem-da-ligacao";

// Linha de uma Ligação em qualquer lista do Mapa (UI-SPEC "Componentes próprios novos"): o molde
// da LinhaDeLista do Acervo — sem cartão, filete embaixo, 64 px no mínimo, o título é o link e
// cobre a linha inteira por pseudo-elemento (o nome acessível é só o título; alvo de 44 px), a
// meta vai abaixo. O chip de origem e a meta ficam FORA do link, sem interação. Título e meta
// são dado não confiável (T-03-51): sempre texto, nunca HTML do banco — o React escapa.

export type LinhaDeLigacaoProps = {
  titulo: string;
  href: string;
  meta?: string;
  /** As props do par visual de origem (origem, chave, estado, revisadaEm). */
  origem: OrigemDaLigacaoProps;
};

export function LinhaDeLigacao({ titulo, href, meta, origem }: LinhaDeLigacaoProps) {
  return (
    <li
      data-slot="linha-de-ligacao"
      className="relative flex min-h-16 flex-col justify-center gap-1 border-b border-rule py-2 transition-colors duration-150 last:border-b-0 hover:bg-paper-soft has-[a:focus-visible]:bg-paper-soft"
    >
      {/* O link tem 44 px e o contorno de foco; o pseudo-elemento estende o clique à linha toda. */}
      <Link
        href={href}
        className="text-ui flex min-h-11 items-center rounded-sm font-semibold text-ink no-underline [overflow-wrap:anywhere] after:absolute after:inset-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {titulo}
      </Link>
      {meta ? (
        <span className="text-meta -mt-1 pb-1 text-ink-muted [overflow-wrap:anywhere]">{meta}</span>
      ) : null}
      <OrigemDaLigacao {...origem} />
    </li>
  );
}
