import Link from "next/link";
import { cadastroAberto } from "@/modules/identidade/cadastro-aberto/chave";

// O convite a quem ainda não tem conta só aparece com o cadastro aberto: fechado, `/cadastro` é 404 e o link levaria a um beco (a
// leitura falha FECHADA, então um erro de banco também esconde o convite). Fica fora de `page.tsx`, que é chamador cru da sessão.
export async function ConviteCadastro() {
  if (!(await cadastroAberto())) return null;
  return (
    <p className="text-meta text-ink-muted" data-slot="convite-cadastro">
      Ainda não tem conta?{" "}
      <Link href="/cadastro" className="underline">
        Peça a sua
      </Link>{" "}
      para contribuir com fontes e melhorias. O projeto é aberto e gratuito.
    </p>
  );
}
