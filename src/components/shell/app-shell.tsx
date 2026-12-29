import Link from "next/link";
import type { ReactNode } from "react";
import { OfflineBanner } from "@/components/estado/offline-banner";
import { Cabecalho } from "./cabecalho";
import { ENTRADA_DA_ADMINISTRACAO } from "./itens-da-faixa";
import { LinkDeSalto } from "./link-de-salto";
import { MenuSheet } from "./menu-sheet";
import { type ItemDeNavegacao, Navegacao } from "./navegacao";

type Props = {
  children: ReactNode;
  // Itens da faixa inferior (até 1023 px; só para quem está autenticado). Sem itens, não há navegação.
  navegacao?: readonly ItemDeNavegacao[];
  // Itens do Menu e do cabeçalho de 1024 px em diante (a faixa mais a Conta). Padrão: os da faixa.
  itensDoMenu?: readonly ItemDeNavegacao[];
  // Itens só da folha do Menu (depois dos `itensDoMenu`); o cabeçalho de 1024 px não os mostra, para não quebrar os rótulos.
  itensSoNoMenu?: readonly ItemDeNavegacao[];
  // Destinos de administração (só para Admin): bloco "Administração" no Menu e, a partir de 1024 px, um
  // link "Administração" no cabeçalho. Sem itens, nada disso é renderizado.
  itensAdministracao?: readonly ItemDeNavegacao[];
  // Ação de sair, entregue pelo plano de autenticação; sem ela o Menu não mostra "Sair".
  acaoSair?: () => Promise<void>;
  // Lê o e-mail da própria sessão ao abrir o Menu ("Entrou como …"); o layout autenticado entrega a ação, nunca o e-mail.
  lerConta?: () => Promise<{ email: string; papel: "estudante" | "admin" }>;
};

const margens = "px-6 sm:px-8 md:px-12";

export function AppShell({
  children,
  navegacao = [],
  itensDoMenu = navegacao,
  itensSoNoMenu = [],
  itensAdministracao = [],
  acaoSair,
  lerConta,
}: Props) {
  const noCabecalho =
    itensAdministracao.length > 0 ? [...itensDoMenu, ENTRADA_DA_ADMINISTRACAO] : itensDoMenu;
  return (
    <div className="flex min-h-dvh flex-col">
      <LinkDeSalto />
      <Cabecalho
        slotMenu={
          <MenuSheet
            itens={[...itensDoMenu, ...itensSoNoMenu]}
            itensAdministracao={itensAdministracao}
            acaoSair={acaoSair}
            lerConta={lerConta}
          />
        }
        navegacao={
          noCabecalho.length > 0 ? <Navegacao itens={noCabecalho} posicao="cabecalho" /> : null
        }
      />
      <main id="conteudo" tabIndex={-1} className={`flex-1 py-8 outline-none md:py-12 ${margens}`}>
        <OfflineBanner />
        {children}
      </main>
      {navegacao.length > 0 ? <Navegacao itens={navegacao} posicao="rodape" /> : null}
      <footer
        className={`text-label flex flex-wrap items-center justify-center gap-x-2 border-t border-rule py-3 text-ink-muted ${margens}`}
      >
        <p className="basis-full pt-1 text-center">
          Projeto filantrópico, gratuito e de código aberto.
        </p>
        <Link
          href="/sobre"
          className="inline-flex min-h-11 items-center px-2 text-ink-muted underline"
        >
          Quem fez
        </Link>
        <span aria-hidden="true">·</span>
        <Link
          href="/privacidade"
          className="inline-flex min-h-11 items-center px-2 text-ink-muted underline"
        >
          Aviso de privacidade
        </Link>
        <span aria-hidden="true">·</span>
        <Link
          href="/creditos"
          className="inline-flex min-h-11 items-center px-2 text-ink-muted underline"
        >
          Créditos
        </Link>
        <span aria-hidden="true">·</span>
        <Link
          href="/contribuir"
          className="inline-flex min-h-11 items-center px-2 text-ink-muted underline"
        >
          Como contribuir
        </Link>
      </footer>
    </div>
  );
}
