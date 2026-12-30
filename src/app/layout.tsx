import type { Metadata } from "next";
import { cookies } from "next/headers";
import { connection } from "next/server";
import type { CSSProperties, ReactNode } from "react";
import { escalaDoPasso, lerPreferencias } from "@/modules/aparencia/preferencias";
import { DESCRICAO_DO_SITE } from "@/modules/apresentacao/textos";
import { urlPublica } from "@/modules/apresentacao/url-publica";
import "./globals.css";
import { tipografiaCorpo, tipografiaExibicao, tipografiaGrego } from "./tipografia";

// A descrição e os dados de compartilhamento valem para o site todo: é o que o buscador e a prévia de um link colado
// numa conversa mostram. A imagem vem de `opengraph-image.tsx`. As telas de quem entrou nunca chegam a um robô (levam
// à entrada), então a descrição geral não expõe nada delas.
export const metadata: Metadata = {
  metadataBase: urlPublica(),
  title: "Jesus nas Fontes",
  description: DESCRICAO_DO_SITE,
  openGraph: {
    type: "website",
    locale: "pt_BR",
    siteName: "Jesus nas Fontes",
    title: "Jesus nas Fontes",
    description: DESCRICAO_DO_SITE,
  },
  twitter: {
    card: "summary_large_image",
    title: "Jesus nas Fontes",
    description: DESCRICAO_DO_SITE,
  },
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Renderização dinâmica: o nonce da política de conteúdo muda a cada requisição, e o tema e o
  // tamanho do texto vêm dos cookies, lidos no servidor para o HTML já sair certo (sem salto).
  await connection();
  const { tema, passo } = lerPreferencias(await cookies());
  const estilo = { "--escala-texto": String(escalaDoPasso(passo)) } as CSSProperties;
  return (
    <html
      lang="pt-BR"
      className={`${tipografiaCorpo.variable} ${tipografiaExibicao.variable} ${tipografiaGrego.variable}`}
      data-tema={tema ?? undefined}
      style={estilo}
    >
      <body>{children}</body>
    </html>
  );
}
