import { cadastroAberto } from "@/modules/identidade/cadastro-aberto/chave";
import { FormularioEntrada } from "./formulario-email";

// UMA leitura da chave do cadastro por requisição, no servidor, e o booleano vai ao formulário: com o cadastro aberto o texto de entrada é
// neutro e há uma só linha de convite; fechado, vale o texto do grupo fechado, sem convite. A leitura falha FECHADA (erro de banco = fechado).
// Fica fora de `page.tsx`, que é chamador cru da sessão (guarda G14: lista fechada de imports).
export async function EntradaDoSite({ ficha }: { ficha: string }) {
  return <FormularioEntrada ficha={ficha} cadastroAberto={await cadastroAberto()} />;
}
