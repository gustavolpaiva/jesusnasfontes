import { notFound } from "next/navigation";
import { cadastroAberto } from "@/modules/identidade/cadastro-aberto/chave";
import {
  MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA,
  TEXTO_DO_CADASTRO_ABERTO_PROVISORIO,
} from "@/modules/identidade/cadastro-aberto/textos";
import { FormularioCadastro } from "./formulario-cadastro";

// Página pública do cadastro aberto (ABRE-01; AD6-13). NASCE 404: a chave é lida no servidor a cada pedido e, fechada ou ilegível,
// a resposta é a mesma de qualquer endereço inexistente. Nada aqui diz à tela pública que a chave existe.
export const dynamic = "force-dynamic";

// debt: o `loading.tsx` do grupo `(publico)` manda o primeiro byte (status 200) antes de o corpo da página rodar, então `notFound()` aqui
// devolve a tela de 404 com status 200 (medido no e2e do 06-36; `generateMetadata` com `notFound()` não muda isso). O corpo é idêntico ao
// de um endereço inexistente, mas o STATUS ainda distingue. Fechar exige tocar o `proxy.ts` ou o layout/loading do grupo (fora do 06-36).
export default async function PaginaCadastro() {
  if (!(await cadastroAberto())) notFound();
  return (
    <div className="coluna-leitura flex flex-col gap-6">
      <FormularioCadastro
        texto={TEXTO_DO_CADASTRO_ABERTO_PROVISORIO}
        mensagem={MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA}
      />
    </div>
  );
}
