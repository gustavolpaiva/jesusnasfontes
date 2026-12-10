import { notFound } from "next/navigation";
import { CamposDeHumano } from "@/components/formulario/campos-de-humano";
import { cadastroAberto } from "@/modules/identidade/cadastro-aberto/chave";
import {
  MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA,
  TEXTO_DO_CADASTRO_ABERTO_PROVISORIO,
} from "@/modules/identidade/cadastro-aberto/textos";
import { FormularioCadastro } from "./formulario-cadastro";

// Página pública do cadastro aberto (ABRE-01; AD6-13). NASCE 404: a chave é lida no servidor a cada pedido e, fechada ou ilegível,
// a resposta é a mesma de qualquer endereço inexistente. Nada aqui diz à tela pública que a chave existe.
export const dynamic = "force-dynamic";

// A página mora no grupo `(cadastro-publico)`, sem `loading.tsx`: com um carregando acima, o primeiro byte (status 200) sai antes de
// `notFound()` e o STATUS distinguiria o cadastro fechado de um endereço inexistente (achado do Codex no 06-47). O e2e exige 404.
export default async function PaginaCadastro() {
  if (!(await cadastroAberto())) notFound();
  return (
    <div className="coluna-leitura flex flex-col gap-6">
      <FormularioCadastro
        texto={TEXTO_DO_CADASTRO_ABERTO_PROVISORIO}
        mensagem={MENSAGEM_UNICA_DO_CADASTRO_PROVISORIA}
        humano={<CamposDeHumano escopo="cadastro" />}
      />
    </div>
  );
}
