import type { ReactNode } from "react";

// O layout da conversa (plano 04-24b; ASST-05, D-21, D-22; UI-SPEC "Layout de /assistente"). Só marcação e classes: nenhum estado, nenhum
// efeito e nenhuma leitura de largura em JavaScript, para a MESMA marcação servir às duas disposições (duas renderizações escolhidas por
// script descompassariam a hidratação). Pode ser importado por componente de servidor e de cliente.
//
// - Até 1023 px: uma coluna. A resposta vem primeiro e o Mapa depois; o painel do Mapa se recolhe sozinho atrás do gatilho (ver o painel).
// - De 1024 px em diante (`lg:`, o ponto em que o cabeçalho também muda): grade de duas colunas, a conversa limitada à coluna de leitura e o
//   Mapa numa coluna fixa de 24 rem, com 32 px de folga. Sem `sticky`: rolar uma coluna dentro da página criaria rolagem dupla.
// - A segunda coluna só existe quando há Mapa para mostrar; nos demais estados a conversa ocupa o mesmo lugar e nada pula quando a resposta chega.
//
// Este arquivo não importa o módulo do app que responde e não escreve o nome da tela por extenso: a contagem fixa de linhas da superfície
// (`tests/support/superficie`) não muda por causa dele.

/**
 * Classes da coluna de leitura da conversa (formulário, espera, erro, resposta): nunca estica além de 25,5 vezes o tamanho de texto do
 * Estudante (a medida acompanha a escala de texto dele). A classe é literal: o Tailwind só vê o que está escrito por inteiro.
 */
export const COLUNA_DE_LEITURA =
  "flex min-w-0 max-w-[calc(25.5*var(--text-leitura))] flex-col gap-8";

/** A largura da página: a coluna de leitura sozinha até 1023 px; de 1024 px em diante cabe a coluna do Mapa (24 rem) ao lado, com 32 px de folga. */
export function PaginaDaConversa({ children }: { children: ReactNode }) {
  return (
    <div
      data-slot="pagina-da-conversa"
      className="mx-auto flex w-full max-w-[calc(25.5*var(--text-leitura))] flex-col gap-8 lg:max-w-[calc(25.5*var(--text-leitura)_+_2rem_+_24rem)]"
    >
      {children}
    </div>
  );
}

/**
 * A resposta e, quando houver, o Mapa ao lado. Sem `mapa` é só a coluna da resposta; com `mapa`, a grade de duas colunas a partir de 1024 px
 * (`minmax(0,1fr)` deixa a coluna da resposta encolher em vez de empurrar a página para o lado) e a pilha abaixo disso.
 */
export function LayoutDaConversa({ resposta, mapa }: { resposta: ReactNode; mapa?: ReactNode }) {
  return (
    <div
      data-slot="layout-da-conversa"
      data-com-mapa={mapa ? "sim" : "nao"}
      className={
        mapa
          ? "grid gap-8 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start"
          : "flex flex-col gap-8"
      }
    >
      <div className={COLUNA_DE_LEITURA}>{resposta}</div>
      {mapa ?? null}
    </div>
  );
}
