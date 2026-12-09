import { Button } from "@/components/ui/button";
import { exigirSessaoEmAnalise, sair } from "@/modules/identidade/sessao";

// Depende da sessão: nunca gerada no build.
export const dynamic = "force-dynamic";

export const metadata = { title: "Sua conta está em análise" };

// debt: texto PROVISÓRIO (UI-SPEC, Tela 5); mover para modules/identidade/cadastro-aberto/textos.ts quando o 06-33 for reaberto.
const TEXTO_DA_ESPERA_PROVISORIO =
  "Recebemos o seu cadastro. Um Admin precisa aprová-lo antes que você use o Jesus nas Fontes. Quando for aprovado, basta entrar de novo.";

// Só a espera: nenhuma consulta além da guarda, nenhum dado da conta, nenhum prazo, nenhuma contagem (ABRE-04).
export default async function PaginaEmAnalise() {
  await exigirSessaoEmAnalise();
  return (
    <div className="coluna-leitura flex flex-col gap-6">
      {/* debt: foco inicial no h1 (UI-SPEC) exige componente cliente; conferência visual no 06-46. */}
      <h1 className="text-display">Sua conta está em análise</h1>
      <p className="text-leitura">{TEXTO_DA_ESPERA_PROVISORIO}</p>
      <form action={sair}>
        <Button type="submit" variant="secondary">
          Sair
        </Button>
      </form>
    </div>
  );
}
