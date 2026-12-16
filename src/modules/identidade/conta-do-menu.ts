"use server";

import { exigirSessao } from "./sessao";

// O e-mail e o papel do "Entrou como …" do Menu (demanda 30830d96). Ação de servidor chamada só quando a pessoa ABRE o Menu:
// o e-mail nunca vai no HTML nem no payload das telas, que as guardas de privacidade exigem livres de e-mail. Mesma guarda das
// demais ações do Estudante (sessão, segundo fator do Admin, consentimento); devolve só dados da própria sessão.
export async function lerContaDoMenu(): Promise<{ email: string; papel: "estudante" | "admin" }> {
  const { usuario } = await exigirSessao();
  return { email: usuario.email, papel: usuario.papel };
}
