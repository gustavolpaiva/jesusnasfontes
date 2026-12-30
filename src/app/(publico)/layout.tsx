import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { ITEM_DO_TEMA } from "@/components/shell/itens-da-faixa";

// Telas públicas: cabeçalho com a marca e o Menu, sem navegação (a navegação é de quem entrou).
export default function LayoutPublico({ children }: { children: ReactNode }) {
  return <AppShell itensSoNoMenu={[ITEM_DO_TEMA]}>{children}</AppShell>;
}
