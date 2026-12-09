import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";

// Grupo próprio do `/cadastro`, com a MESMA casca das telas públicas, mas SEM `loading.tsx`: o carregando do grupo `(publico)` manda o
// primeiro byte (status 200) antes de a página rodar, e então `notFound()` já não consegue mudar o status. Com a chave fechada o
// `/cadastro` tem de responder 404, como qualquer endereço inexistente (ABRE-01; achado do Codex no 06-47). Mexer na casca de `(publico)`
// pede o mesmo aqui.
export default function LayoutCadastroPublico({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
