import { History } from "lucide-react";
import Link from "next/link";
import { ConsentimentoDoAssistente } from "@/components/assistente/consentimento-do-assistente";
import { FormularioDePergunta } from "@/components/assistente/formulario-de-pergunta";
import { PaginaDaConversa } from "@/components/assistente/layout-da-conversa";
import { Button } from "@/components/ui/button";
import {
  consentimentoVigente,
  textoEHashDoConsentimento,
} from "@/modules/assistente/consentimento-assistente";
import { MAX_CARACTERES_DA_PERGUNTA } from "@/modules/assistente/instrucoes";
import { CONSENTIMENTO_CONFIRMADO_PELO_DONO } from "@/modules/assistente/texto-de-consentimento";
import { exigirSessao } from "@/modules/identidade/sessao";

// Título fixo: a pergunta nunca entra no título nem na URL (PRIV-04).
export const metadata = { title: "Pergunte ao Acervo" };

// A rota do Assistente (planos 04-13b e 04-27; ASST-01, ASST-02, ASST-05, ASST-15). A página não lê parâmetro algum (a pergunta é um POST, ver
// `formulario-de-pergunta.tsx`) e a resposta não é guardada em cache. Sem o aceite da versão ATUAL do aviso (lido aqui, no servidor, pela sessão)
// a página mostra só o aviso e NÃO monta o formulário: o campo de pergunta não existe no HTML. O interruptor é lido pelo servidor a
// cada pergunta, não aqui. A consulta do aceite que falha derruba a página (erro, nunca "aceito" nem "sem aceite" por engano).
//
// Largura: coluna de leitura sozinha até 1023 px; de 1024 px em diante cabe a coluna do Mapa (24 rem) ao lado, com 32 px de folga.
export const dynamic = "force-dynamic";

export default async function PaginaDoAssistente() {
  const { usuario } = await exigirSessao();

  if (!(await consentimentoVigente(usuario.id))) {
    const { versao, texto, hash } = textoEHashDoConsentimento();
    return (
      <PaginaDaConversa>
        <ConsentimentoDoAssistente
          versao={versao}
          paragrafos={texto.split("\n\n")}
          hashCurto={hash.slice(0, 12)}
          provisorio={!CONSENTIMENTO_CONFIRMADO_PELO_DONO}
        />
      </PaginaDaConversa>
    );
  }

  return (
    <PaginaDaConversa>
      <header className="flex max-w-[calc(25.5*var(--text-leitura))] flex-col items-start gap-3">
        <p className="text-label text-rubric">Assistente</p>
        <h1 className="text-display">Pergunte ao Acervo</h1>
        <p className="text-leitura">
          Escreva sua pergunta em português. A resposta usa só as Fontes do Acervo, e cada afirmação
          traz a Citação, no idioma original da Fonte. Se o Acervo não tiver Fonte, o Assistente diz
          isso.
        </p>
        <Button asChild variant="ghost" className="-ml-4">
          <Link href="/assistente/historico">
            <History aria-hidden="true" strokeWidth={1.5} />
            Histórico
          </Link>
        </Button>
      </header>
      <FormularioDePergunta limite={MAX_CARACTERES_DA_PERGUNTA} />
    </PaginaDaConversa>
  );
}
