import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { exigirSessaoEmAnalise } from "@/modules/identidade/sessao";

// Conta do cadastro aberto que espera o Admin (ABRE-04, AD6-28): fora do grupo do Estudante, cuja guarda
// redirecionaria para esta mesma rota. A guarda é própria: aprovada vai a /trilhas, sem sessão vai à entrada.
// Casca sem navegação e sem a ação de sair no Menu: o único "Sair" é o botão da página.
export default async function LayoutEmAnalise({ children }: { children: ReactNode }) {
  await exigirSessaoEmAnalise();
  return <AppShell>{children}</AppShell>;
}
