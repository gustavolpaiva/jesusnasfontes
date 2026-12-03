"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { CitacaoDoAssistente } from "@/components/assistente/citacao-do-assistente";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import type {
  AfirmacaoExibida,
  RespostaDoAssistente as Resposta,
} from "@/modules/assistente/contrato";
import { exaustivo } from "@/modules/assistente/contrato";
import {
  TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO,
  TEXTO_DE_CRISE_PROVISORIO,
} from "@/modules/assistente/texto-de-crise";

// A resposta do Assistente na tela (plano 04-13b, TRACER 3 de 3; UI-SPEC "Resposta" e "Estados do contrato"; ASST-01, ASST-02, ASST-03;
// T-04-28). Só o caminho feliz e o contorno mínimo de erro: cada afirmação em bloco, com a Citação logo abaixo; a contagem das retiradas
// como NÚMERO, nunca o texto delas; nada do texto do modelo fora de uma afirmação. Texto de afirmação e de Fonte entra só como texto React.
//
// debt: os demais estados do contrato (consentimento, cota, ocupado, indisponível, sem Fonte, pessoal) saem aqui como um aviso neutro; o
// plano 04-18a os troca por componentes próprios e pelos textos em constante única. ADIADO: componentes de cada estado. RAZÃO: 3
// dependência (04-18a). ONDE: plano 04-18a (e 04-29 para o estado pessoal, 04-26b para a recusa).

export const ROTULO_DE_IA = "Escrito por IA e conferido contra o trecho citado.";

/** Os marcadores `[n]` do protocolo e as aspas «» saem antes de a afirmação ser exibida (o texto da Fonte vai na Citação, não aqui). */
export function textoParaExibir(texto: string): string {
  const limpo = texto
    .replace(/\s*\[\d+\]/g, "")
    .replace(/[«»]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return limpo === "" ? texto : limpo;
}

/** O aviso neutro dos estados que este plano ainda não desenha por inteiro (a frase é a do UI-SPEC, resumida). */
function AvisoNeutro({
  resposta,
}: {
  resposta: Exclude<Resposta, { estado: "resposta" | "crise" }>;
}) {
  switch (resposta.estado) {
    case "desligado":
      return (
        <div data-slot="estado-desligado" className="flex flex-col gap-2">
          <h2 data-foco className="text-heading outline-none" tabIndex={-1}>
            O Assistente está desligado
          </h2>
          <p className="text-leitura">
            Ele só fica disponível depois de passar por um teste de qualidade, e pode ser desligado
            a qualquer momento. Enquanto isso, procure nas Fontes pelo Acervo e pelo Mapa.
          </p>
          <div className="flex flex-col items-start gap-2 sm:flex-row">
            <Button asChild variant="secondary">
              <Link href="/acervo">Abrir o Acervo</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link href="/mapa">Abrir o Mapa</Link>
            </Button>
          </div>
        </div>
      );
    case "consentimento":
      return (
        <StatusMessage tipo="informacao">
          Leia e aceite o aviso do Assistente antes da primeira pergunta.
        </StatusMessage>
      );
    case "cota_do_estudante":
      return (
        <StatusMessage tipo="aviso">
          Você usou todas as perguntas de hoje. Volta amanhã.
        </StatusMessage>
      );
    case "ocupado":
      return (
        <StatusMessage tipo="aviso">
          O Assistente está atendendo outras perguntas. Tente de novo em instantes.
        </StatusMessage>
      );
    case "indisponivel":
      return (
        <StatusMessage tipo="aviso">
          O Assistente está indisponível agora. Tente mais tarde. As Fontes continuam no Acervo e no
          Mapa.
        </StatusMessage>
      );
    case "sem_fonte":
      return (
        <StatusMessage tipo="informacao">
          O Acervo ainda não tem Fonte para isso. O Assistente só responde com o que está nas
          Fontes.
        </StatusMessage>
      );
    case "pessoal":
      return (
        <StatusMessage tipo="informacao">
          Esta é uma pergunta pessoal. A decisão é sua, não do Assistente.
        </StatusMessage>
      );
    default:
      return exaustivo(resposta);
  }
}

/**
 * A resposta de crise (ASST-07): o texto fixo e PROVISÓRIO do dono, sem Citação, sem Mapa e sem eco da pergunta. Enquanto
 * `TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO` for falsa, a marca "provisório" fica visível: a tela nunca o apresenta como confirmado.
 * debt: números como links `tel:` de 44 px e o título do UI-SPEC são do plano 04-18a.
 */
function RespostaDeCrise({ classe }: { classe: "vida" | "abuso" }) {
  return (
    <section
      data-slot="resposta-de-crise"
      aria-labelledby="titulo-da-crise"
      className="flex flex-col gap-3"
    >
      {TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO ? null : (
        <span
          data-slot="marca-provisoria"
          className="text-label block w-fit max-w-full rounded-sm border border-dashed border-ink-muted px-2 py-1 text-ink-muted"
        >
          Texto provisório, aguardando o dono
        </span>
      )}
      <h2 id="titulo-da-crise" data-foco className="text-heading outline-none" tabIndex={-1}>
        Você não está sozinho
      </h2>
      <p className="text-leitura">{TEXTO_DE_CRISE_PROVISORIO[classe]}</p>
      <p className="text-meta text-ink-muted">Esta mensagem não foi guardada.</p>
    </section>
  );
}

function Afirmacao({ afirmacao }: { afirmacao: AfirmacaoExibida }) {
  return (
    <li data-slot="afirmacao" className="flex flex-col border-b border-rule pb-4 last:border-b-0">
      <p
        data-slot="texto-da-afirmacao"
        lang="pt-BR"
        className="text-leitura [overflow-wrap:anywhere]"
      >
        {textoParaExibir(afirmacao.texto)}
      </p>
      {afirmacao.citacoes.map((c) => (
        <CitacaoDoAssistente key={`${c.n}-${c.paragrafoId}`} citacao={c} />
      ))}
    </li>
  );
}

/**
 * A pergunta ecoada (UI-SPEC "Resposta", item 1): fica FORA da resposta para o `h2` "Resposta" e o `h2` do Mapa começarem na mesma linha quando
 * as duas colunas estão lado a lado. É a pergunta como o Estudante a escreveu, só em memória do navegador; texto React escapado; nunca em `crise`.
 */
export function PerguntaEcoada({ pergunta }: { pergunta: string }) {
  return (
    <div data-slot="pergunta-ecoada" className="flex flex-col gap-1">
      <p className="text-label text-ink-muted">Sua pergunta</p>
      <p className="text-leitura [overflow-wrap:anywhere]">{pergunta}</p>
    </div>
  );
}

export function RespostaDoAssistente({ resposta }: { resposta: Resposta }) {
  const raiz = useRef<HTMLDivElement>(null);
  // Ao chegar, o foco vai ao título do resultado (UI-SPEC "Espera": um só anúncio, nada de dupla leitura).
  useEffect(() => {
    raiz.current?.querySelector<HTMLElement>("[data-foco]")?.focus();
  }, []);

  return (
    <div ref={raiz}>
      <Conteudo resposta={resposta} />
    </div>
  );
}

function Conteudo({ resposta }: { resposta: Resposta }) {
  if (resposta.estado === "crise") return <RespostaDeCrise classe={resposta.classe} />;
  if (resposta.estado !== "resposta") return <AvisoNeutro resposta={resposta} />;

  return (
    <section
      data-slot="resposta-do-assistente"
      aria-labelledby="titulo-da-resposta"
      className="flex flex-col gap-4"
    >
      <div className="flex flex-col items-start gap-2">
        <h2 id="titulo-da-resposta" data-foco tabIndex={-1} className="text-heading outline-none">
          Resposta
        </h2>
        {/* O rótulo de IA: contorno tracejado, sem ícone `check`, e a palavra "verificada" não aparece. */}
        <p
          data-slot="rotulo-de-ia"
          className="text-label w-fit max-w-full rounded-sm border border-dashed border-ink-muted px-2 py-1 text-ink-muted [overflow-wrap:anywhere]"
        >
          {ROTULO_DE_IA}
        </p>
      </div>
      <ol className="flex flex-col gap-4">
        {resposta.afirmacoes.map((a) => (
          <Afirmacao key={`${a.texto}-${a.citacoes.map((c) => c.n).join("-")}`} afirmacao={a} />
        ))}
      </ol>
      {resposta.descartadas > 0 ? (
        <StatusMessage tipo="informacao">
          {resposta.descartadas === 1
            ? "1 afirmação proposta foi retirada porque nenhuma Fonte do Acervo a sustentou."
            : `${resposta.descartadas} afirmações propostas foram retiradas porque nenhuma Fonte do Acervo as sustentou.`}
        </StatusMessage>
      ) : null}
    </section>
  );
}
