"use client";

import { useEffect, useRef } from "react";
import {
  EstadoDeConsentimento,
  EstadoDeCota,
  EstadoDeCrise,
  EstadoDesligado,
  EstadoIndisponivel,
  EstadoOcupado,
  EstadoPessoal,
  EstadoSemFonte,
  ListaDeAfirmacoes,
} from "@/components/assistente/estados-do-assistente";
import { StatusMessage } from "@/components/estado/status-message";
import type { RespostaDoAssistente as Resposta } from "@/modules/assistente/contrato";
import { exaustivo } from "@/modules/assistente/contrato";
import { RESPOSTA, ROTULO_DE_IA } from "@/modules/assistente/textos";

// Reexporta as assinaturas públicas do plano 04-13b: o texto do Assistente agora vive em modules/assistente/textos.ts (04-18a).
export { ROTULO_DE_IA, textoParaExibir } from "@/modules/assistente/textos";

// A resposta do Assistente na tela (plano 04-13b; UI-SPEC "Resposta" e "Estados do contrato"; ASST-01, ASST-02, ASST-03): o
// caminho feliz continua AQUI — cada afirmação em texto React com a Citação logo abaixo e a contagem das retiradas como NÚMERO,
// nunca o texto delas — e os oito estados que não são o caminho feliz do Assistente passam aos componentes de
// estados-do-assistente.tsx, do plano 04-18a, com os textos em constantes únicas de modules/assistente/textos.ts.
//
// O `switch` de Conteudo, embaixo, é EXAUSTIVO sobre a união do contrato e termina em `exaustivo`: um `case` removido deixa
// este arquivo de compilar, e um estado novo no contrato do Assistente também reprova (o `Record` do teste de estados prende a
// união inteira). A resposta só aparece inteira, depois de validada; a pergunta do Estudante nunca é ecoada em `crise`; e o
// texto do modelo do Assistente nunca aparece fora de uma afirmação (T-04-28: só texto React, nunca HTML).

/** O caminho feliz do Assistente: o título, o rótulo de IA, as afirmações e, se houve retiradas, só a contagem. */
function RespostaValidada({ resposta }: { resposta: Extract<Resposta, { estado: "resposta" }> }) {
  return (
    <section
      data-slot="resposta-do-assistente"
      aria-labelledby="titulo-da-resposta"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col items-start gap-2">
        <h2 id="titulo-da-resposta" data-foco tabIndex={-1} className="text-heading outline-none">
          {RESPOSTA.titulo}
        </h2>
        {/* O rótulo de IA: contorno tracejado, sem ícone `check`, e a palavra "verificada" não aparece. */}
        <p
          data-slot="rotulo-de-ia"
          className="text-label w-fit max-w-full rounded-sm border border-dashed border-ink-muted px-2 py-1 text-ink-muted [overflow-wrap:anywhere]"
        >
          {ROTULO_DE_IA}
        </p>
      </div>
      <ListaDeAfirmacoes afirmacoes={resposta.afirmacoes} />
      {resposta.descartadas > 0 ? (
        <StatusMessage tipo="informacao">{RESPOSTA.parcial(resposta.descartadas)}</StatusMessage>
      ) : null}
    </section>
  );
}

/**
 * A pergunta ecoada (UI-SPEC "Resposta", item 1): fica FORA da resposta para o `h2` "Resposta" e o `h2` do Mapa começarem na mesma
 * linha quando as duas colunas estão lado a lado. É a pergunta do Estudante como ela foi escrita, só em memória do navegador;
 * texto React escapado; o Assistente nunca a ecoa em `crise`.
 */
export function PerguntaEcoada({ pergunta }: { pergunta: string }) {
  return (
    <div data-slot="pergunta-ecoada" className="flex flex-col gap-1">
      <p className="text-label text-ink-muted">Sua pergunta</p>
      <p className="text-leitura [overflow-wrap:anywhere]">{pergunta}</p>
    </div>
  );
}

/**
 * Um componente por estado do contrato do Assistente: o `switch` termina em `exaustivo`, então um `case` que falte não compila.
 */
function Conteudo({
  resposta,
  aoTentarDeNovo,
}: {
  resposta: Resposta;
  aoTentarDeNovo?: () => void;
}) {
  switch (resposta.estado) {
    // A crise vem primeiro (ASST-07): nada além do bloco de ajuda do dono, sem Citação e sem Mapa.
    case "crise":
      return <EstadoDeCrise classe={resposta.classe} />;
    case "resposta":
      return <RespostaValidada resposta={resposta} />;
    case "pessoal":
      return <EstadoPessoal resposta={resposta} />;
    case "consentimento":
      return <EstadoDeConsentimento />;
    case "desligado":
      return <EstadoDesligado />;
    case "cota_do_estudante":
      return (
        <EstadoDeCota
          usadas={resposta.usadas}
          limite={resposta.limite}
          voltaEm={resposta.voltaEm}
        />
      );
    case "ocupado":
      return <EstadoOcupado aoTentarDeNovo={aoTentarDeNovo} />;
    case "indisponivel":
      return (
        <EstadoIndisponivel
          motivo={resposta.motivo}
          voltaEm={resposta.voltaEm}
          aoTentarDeNovo={aoTentarDeNovo}
        />
      );
    case "sem_fonte":
      return <EstadoSemFonte descartadas={resposta.descartadas} />;
    default:
      return exaustivo(resposta);
  }
}

export function RespostaDoAssistente({
  resposta,
  aoTentarDeNovo,
}: {
  resposta: Resposta;
  /** Reenvia a pergunta mantida no campo (`ocupado` e `indisponivel` sem hora); quem guarda o texto é o formulário. */
  aoTentarDeNovo?: () => void;
}) {
  const raiz = useRef<HTMLDivElement>(null);
  // Ao chegar, o foco vai ao título do estado que o Assistente devolveu (UI-SPEC "Espera": um só anúncio, nada de dupla leitura).
  useEffect(() => {
    raiz.current?.querySelector<HTMLElement>("[data-foco]")?.focus();
  }, []);

  return (
    <div ref={raiz}>
      <Conteudo resposta={resposta} aoTentarDeNovo={aoTentarDeNovo} />
    </div>
  );
}
