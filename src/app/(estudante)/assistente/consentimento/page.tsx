import { redirect } from "next/navigation";

// O endereço que o estado "consentimento" da resposta aponta ("Ler o aviso", plano 04-18a). O aviso mora na própria rota da conversa (plano
// 04-27): quem não aceitou a versão atual o vê ali, no lugar do campo de pergunta; quem já aceitou vê a conversa. Não há segunda cópia do aviso.
export const dynamic = "force-dynamic";

export default function PaginaDoAviso(): never {
  redirect("/assistente");
}
