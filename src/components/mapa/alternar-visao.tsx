"use client";

import { Check, List, Network } from "lucide-react";
import { item, livre, marcado } from "@/components/acervo/filtro-nivel";
import { DESENHO } from "@/modules/mapa/textos";

// Os dois botões da visão das ligações (plano 03-44; MAPA-06, D-21; 03-UI-SPEC §6): "Ver em lista" e
// "Ver desenho", no desenho do filtro (44 px, inversão de cor e `check` ao marcar), `aria-pressed`, em
// `role="group"`. Trocar de visão não muda a URL nem a rolagem e o foco FICA no botão acionado (os
// botões nunca saem da árvore). O `aria-live` escondido anuncia "Mostrando o desenho" ou "Mostrando a
// lista". Quando o aparelho não abre o desenho, "Ver desenho" fica `aria-disabled` (focável, sem
// `disabled`) com a razão em texto ao lado, ligada por `aria-describedby`.

export type Visao = "lista" | "desenho";

const ID_DA_RAZAO = "razao-do-desenho";

export function AlternarVisao({
  visao,
  aoEscolher,
  desenhoIndisponivel,
  anuncio,
}: {
  visao: Visao;
  aoEscolher: (visao: Visao) => void;
  /** O aparelho não abre o desenho: o botão fica `aria-disabled` e a razão aparece em texto. */
  desenhoIndisponivel: boolean;
  /** O que o `aria-live` diz agora; vazio até a primeira troca. */
  anuncio: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      {/* biome-ignore lint/a11y/useSemanticElements: o UI-SPEC §6 manda `role="group"` com `aria-label`; um `fieldset` traria a moldura e o `legend` do navegador. */}
      <div role="group" aria-label={DESENHO.titulo} className="flex flex-wrap gap-2">
        <button
          type="button"
          aria-pressed={visao === "lista"}
          onClick={() => aoEscolher("lista")}
          className={`${item} ${visao === "lista" ? marcado : livre}`}
        >
          {visao === "lista" ? (
            <Check aria-hidden="true" strokeWidth={2} className="size-3 shrink-0" />
          ) : (
            <List aria-hidden="true" strokeWidth={1.5} className="size-4 shrink-0" />
          )}
          {DESENHO.verEmLista}
        </button>
        <button
          type="button"
          aria-pressed={visao === "desenho"}
          aria-disabled={desenhoIndisponivel ? "true" : undefined}
          aria-describedby={desenhoIndisponivel ? ID_DA_RAZAO : undefined}
          onClick={() => {
            if (!desenhoIndisponivel) aoEscolher("desenho");
          }}
          className={`${item} ${visao === "desenho" ? marcado : livre} ${
            desenhoIndisponivel ? "cursor-not-allowed opacity-50" : ""
          }`}
        >
          {visao === "desenho" ? (
            <Check aria-hidden="true" strokeWidth={2} className="size-3 shrink-0" />
          ) : (
            <Network aria-hidden="true" strokeWidth={1.5} className="size-4 shrink-0" />
          )}
          {DESENHO.verDesenho}
        </button>
      </div>
      {desenhoIndisponivel ? (
        <p id={ID_DA_RAZAO} className="text-meta text-ink-muted">
          {DESENHO.semWebGlDescricao}
        </p>
      ) : null}
      <p aria-live="polite" className="sr-only">
        {anuncio}
      </p>
    </div>
  );
}
