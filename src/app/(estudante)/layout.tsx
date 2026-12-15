import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { ITENS_DA_FAIXA, ITENS_SO_NO_MENU, itensDoMenu } from "@/components/shell/itens-da-faixa";
import { DESTINOS_DE_ADMINISTRACAO } from "@/modules/acervo/navegacao-admin";
import { assistenteLigado } from "@/modules/assistente/ligado";
import { lerContaDoMenu } from "@/modules/identidade/conta-do-menu";
import { exigirSessao, sair } from "@/modules/identidade/sessao";

// Tudo sob este grupo exige sessão; a página também confere (o layout não roda em toda navegação).
// Os destinos de administração só existem na casca de quem é Admin (e as rotas conferem de novo).
// O item "Assistente" do Menu só entra com o interruptor ligado: UMA leitura por requisição, depois da sessão, fechada por padrão
// (falha ou mais de 1 s esconde o item) e só no servidor; a faixa de quatro itens não muda.
export default async function LayoutEstudante({ children }: { children: ReactNode }) {
  const { usuario } = await exigirSessao();
  const assistente = await assistenteLigado();
  return (
    <AppShell
      navegacao={ITENS_DA_FAIXA}
      itensDoMenu={itensDoMenu({ assistente })}
      itensSoNoMenu={ITENS_SO_NO_MENU}
      itensAdministracao={usuario.papel === "admin" ? DESTINOS_DE_ADMINISTRACAO : undefined}
      acaoSair={sair}
      lerConta={lerContaDoMenu}
    >
      {children}
    </AppShell>
  );
}
