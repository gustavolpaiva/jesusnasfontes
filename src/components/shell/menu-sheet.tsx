"use client";

import { ChevronDown, Menu, X } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { AppearanceControls } from "./appearance-controls";
import { ContaDoMenu, type PapelDaConta } from "./conta-do-menu";
import type { ItemDeNavegacao } from "./navegacao";

type Props = {
  // Os mesmos destinos da faixa inferior; só para quem está autenticado.
  itens?: readonly ItemDeNavegacao[];
  // Destinos de administração, só para Admin: sem itens o bloco não é renderizado.
  itensAdministracao?: readonly ItemDeNavegacao[];
  // Ação de sair (Server Action do plano de autenticação). Sem ela, o item não aparece.
  acaoSair?: () => Promise<void>;
  // Lê o e-mail da própria sessão para o "Entrou como …" (Server Action). Chamada só ao ABRIR o Menu, para o e-mail nunca ir no
  // HTML das telas. Ausente nas áreas públicas.
  lerConta?: () => Promise<{ email: string; papel: PapelDaConta }>;
};

const ligacao =
  "text-ui flex min-h-11 items-center rounded-sm px-2 text-foreground no-underline transition-colors duration-150 hover:bg-paper-soft";

// Menu: folha pela direita com navegação, Aparência, Créditos, Aviso de privacidade e Sair.
// Esc fecha e o foco volta ao botão de Menu (comportamento do Radix).
export function MenuSheet({ itens = [], itensAdministracao = [], acaoSair, lerConta }: Props) {
  const [conta, definirConta] = useState<{ email: string; papel: PapelDaConta } | null>(null);
  // Cada abertura relê a sessão: em outra aba a pessoa pode ter saído e entrado com outra conta, e o rótulo guardado da abertura
  // anterior mentiria. Limpa enquanto consulta; a resposta de uma abertura antiga que chegue atrasada é descartada pelo número.
  const abertura = useRef(0);
  const aoAbrirOuFechar = (aberto: boolean) => {
    if (!aberto || !lerConta) return;
    const esta = ++abertura.current;
    definirConta(null);
    // Falha de rede só omite a linha; o Menu segue funcionando.
    lerConta().then(
      (lida) => {
        if (esta === abertura.current) definirConta(lida);
      },
      () => {},
    );
  };
  // Pista de rolagem: a folha rola, mas o rodapé "Sair" é fixo e esconde o que sobra abaixo; sem pista, a lista parecia
  // terminar ali (D1, plano 06-46.1). `maisAbaixo` é verdadeiro enquanto há conteúdo por rolar.
  const [maisAbaixo, definirMaisAbaixo] = useState(false);
  const medir = (el: HTMLElement) => {
    definirMaisAbaixo(el.scrollHeight - el.scrollTop - el.clientHeight > 1);
  };
  return (
    <Sheet onOpenChange={aoAbrirOuFechar}>
      <SheetTrigger asChild>
        <button
          type="button"
          aria-label="Abrir menu"
          className="flex size-11 items-center justify-center rounded-sm text-ink transition-colors duration-150 hover:bg-paper-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <Menu aria-hidden="true" size={22} strokeWidth={1.5} />
        </button>
      </SheetTrigger>
      <SheetContent
        side="right"
        mostrarFechar={false}
        aria-describedby={undefined}
        className="overflow-y-auto"
        ref={(el) => {
          if (el) medir(el);
        }}
        onScroll={(e) => medir(e.currentTarget)}
      >
        <SheetHeader className="sticky top-0 z-10 flex-row items-center justify-between border-b border-border bg-background">
          <SheetTitle>Menu</SheetTitle>
          <SheetClose
            aria-label="Fechar menu"
            className="flex size-11 items-center justify-center rounded-sm transition-colors duration-150 hover:bg-paper-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <X aria-hidden="true" strokeWidth={1.5} className="size-5" />
          </SheetClose>
        </SheetHeader>
        <div className="flex flex-col gap-6 px-4 pb-6">
          {conta ? <ContaDoMenu rotulo={conta.email} papel={conta.papel} /> : null}
          {itens.length > 0 ? (
            <nav aria-label="Navegação do menu">
              <ul className="flex flex-col gap-2">
                {itens.map((item) => (
                  <li key={item.href}>
                    <SheetClose asChild>
                      <Link href={item.href} className={ligacao}>
                        {item.rotulo}
                      </Link>
                    </SheetClose>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
          {itensAdministracao.length > 0 ? (
            <section
              aria-labelledby="menu-administracao"
              data-slot="menu-administracao"
              className="flex flex-col gap-2"
            >
              <h2 id="menu-administracao" className="text-label text-ink-muted">
                Administração
              </h2>
              <ul className="flex flex-col gap-2">
                {itensAdministracao.map((item) => (
                  <li key={item.href}>
                    <SheetClose asChild>
                      <Link href={item.href} className={ligacao}>
                        {item.rotulo}
                      </Link>
                    </SheetClose>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section aria-labelledby="menu-aparencia" className="flex flex-col gap-4">
            <h2 id="menu-aparencia" className="text-label text-ink-muted">
              Aparência
            </h2>
            <AppearanceControls />
          </section>
          <ul className="flex flex-col gap-2 border-t border-border pt-4">
            <li>
              <SheetClose asChild>
                <Link href="/creditos" className={ligacao}>
                  Créditos
                </Link>
              </SheetClose>
            </li>
            <li>
              <SheetClose asChild>
                <Link href="/privacidade" className={ligacao}>
                  Aviso de privacidade
                </Link>
              </SheetClose>
            </li>
          </ul>
        </div>
        {/* Sair fica preso ao rodapé da folha: continua o último item, mas sempre à vista. Dentro da
            rolagem ele ficava abaixo da dobra em tela de notebook, e nada indicava que havia mais. */}
        {acaoSair ? (
          // Pista forte (demanda 6452edb6): a 390 o gradiente sozinho passava por tom de fundo. Enquanto há mais abaixo, o rodapé ganha
          // sombra (há algo por baixo dele), o gradiente é mais alto e uma seta diz "continua"; tudo some no fim da rolagem.
          <div
            data-slot="menu-rodape"
            className={`sticky bottom-0 z-10 mt-auto border-t border-border bg-background px-4 py-3 ${
              maisAbaixo ? "shadow-[0_-6px_12px_-4px_rgb(0_0_0/0.18)]" : ""
            }`}
          >
            {maisAbaixo ? (
              <div
                aria-hidden="true"
                data-slot="menu-pista-de-rolagem"
                className="pointer-events-none absolute inset-x-0 bottom-full flex h-12 items-end justify-center bg-linear-to-t from-background via-background/80 to-transparent pb-1"
              >
                <ChevronDown
                  data-slot="menu-pista-seta"
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-5 text-ink-muted"
                />
              </div>
            ) : null}
            <form action={acaoSair}>
              <button type="submit" className={`${ligacao} w-full text-left`}>
                Sair
              </button>
            </form>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
