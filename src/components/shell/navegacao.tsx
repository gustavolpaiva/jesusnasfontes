"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export type ItemDeNavegacao = {
  href: string;
  rotulo: string;
  // Prefixos de caminho, além do `href`, em que o item também fica ativo (ex.: o Mapa em /passagem).
  prefixosExtras?: readonly string[];
};

// Ativo quando o caminho é o prefixo ou está abaixo dele (segmento inteiro: "/mapas" não ativa "/mapa").
function casa(caminho: string, prefixo: string): boolean {
  return caminho === prefixo || caminho.startsWith(`${prefixo}/`);
}

export function itemEstaAtivo(caminho: string, item: ItemDeNavegacao): boolean {
  return [item.href, ...(item.prefixosExtras ?? [])].some((prefixo) => casa(caminho, prefixo));
}

type Props = {
  itens: readonly ItemDeNavegacao[];
  // "rodape": faixa inferior no fluxo da página (até 1023 px). "cabecalho": links no cabeçalho
  // (a partir de 1024 px). Os dois ficam no HTML e o CSS esconde um deles, então só um aparece
  // para o leitor de tela.
  posicao: "rodape" | "cabecalho";
};

export function Navegacao({ itens, posicao }: Props) {
  const caminho = usePathname();
  if (itens.length === 0) return null;
  const noCabecalho = posicao === "cabecalho";
  // Sem folga lateral na faixa: com quatro colunas em 320 px (80 px cada), "Caderno" em versalete mede
  // 77 px (medido no plano 02-03); com 4 px de cada lado sobravam 72 px e a palavra quebrava no meio.

  return (
    <nav
      aria-label="Seções"
      className={
        noCabecalho
          ? "hidden lg:flex lg:items-stretch lg:gap-2"
          : "mt-auto border-t border-rule pb-[env(safe-area-inset-bottom)] lg:hidden"
      }
    >
      <ul
        className={noCabecalho ? "flex items-stretch gap-2" : "grid"}
        style={
          noCabecalho
            ? undefined
            : { gridTemplateColumns: `repeat(${itens.length}, minmax(0, 1fr))` }
        }
      >
        {itens.map((item) => {
          const ativo = itemEstaAtivo(caminho, item);
          return (
            <li key={item.href} className="flex min-w-0">
              <Link
                href={item.href}
                aria-current={ativo ? "page" : undefined}
                className={[
                  "text-label flex min-w-0 flex-1 items-center justify-center px-0 text-center [overflow-wrap:anywhere] hyphens-auto no-underline transition-colors duration-150",
                  noCabecalho ? "min-h-11 border-b-2 px-4" : "-mt-px min-h-[60px] border-t-2",
                  ativo
                    ? "border-rubric text-rubric"
                    : "border-transparent text-ink-muted hover:bg-paper-soft hover:text-ink",
                ].join(" ")}
              >
                {item.rotulo}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
