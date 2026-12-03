import { FormularioDePergunta } from "@/components/assistente/formulario-de-pergunta";
import { MAX_CARACTERES_DA_PERGUNTA } from "@/modules/assistente/instrucoes";
import { exigirSessao } from "@/modules/identidade/sessao";

// Título fixo: a pergunta nunca entra no título nem na URL (PRIV-04).
export const metadata = { title: "Pergunte ao Acervo" };

// A rota do Assistente (plano 04-13b, TRACER 3 de 3; ASST-01, ASST-02, ASST-05). A página não lê parâmetro algum (a pergunta é um POST, ver
// `formulario-de-pergunta.tsx`) e a resposta não é guardada em cache. O interruptor do Assistente é lido pelo servidor a cada pergunta, não aqui:
// quem abre a rota com ele desligado recebe o estado "desligado" ao perguntar. O Menu só ganha o item "Assistente" no plano 04-24a.
//
// Largura: coluna de leitura sozinha até 1023 px; de 1024 px em diante cabe a coluna do Mapa (24 rem) ao lado, com 32 px de folga.
export const dynamic = "force-dynamic";

export default async function PaginaDoAssistente() {
  await exigirSessao();
  return (
    <div className="mx-auto flex w-full max-w-[calc(25.5*var(--text-leitura))] flex-col gap-8 lg:max-w-[calc(25.5*var(--text-leitura)_+_2rem_+_24rem)]">
      <header className="flex max-w-[calc(25.5*var(--text-leitura))] flex-col items-start gap-3">
        <p className="text-label text-rubric">Assistente</p>
        <h1 className="text-display">Pergunte ao Acervo</h1>
        <p className="text-leitura">
          Escreva sua pergunta em português. A resposta usa só as Fontes do Acervo, e cada afirmação
          traz a Citação, no idioma original da Fonte. Se o Acervo não tiver Fonte, o Assistente diz
          isso.
        </p>
      </header>
      <FormularioDePergunta limite={MAX_CARACTERES_DA_PERGUNTA} />
    </div>
  );
}
