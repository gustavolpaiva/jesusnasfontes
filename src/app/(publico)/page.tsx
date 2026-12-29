import { redirect } from "next/navigation";
import { lerSessao } from "@/modules/identidade/sessao";
import { Apresentacao } from "./apresentacao";

// Quem já entrou vai às Trilhas; quem não entrou vê a apresentação do site (o que é, o que existe e quem fez).
// A apresentação fica em `apresentacao.tsx`: este arquivo é chamador cru da sessão e não importa módulo de dado (G14).
export const dynamic = "force-dynamic";

export const metadata = {
  title: "Jesus nas Fontes: estude Jesus sabendo de onde vem cada afirmação",
  alternates: { canonical: "/" },
};

export default async function PaginaInicial() {
  if (await lerSessao()) redirect("/trilhas");
  return <Apresentacao />;
}
