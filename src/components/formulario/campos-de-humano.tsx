"use client";

import { useState } from "react";
import { CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA } from "@/lib/humano-comum";

// Os dois campos da verificação de humano (`src/lib/humano.ts`). A PÁGINA, que é de servidor, emite a ficha de tempo (`emitirFicha`) e a passa ao
// formulário como texto; o formulário a põe aqui, dentro do `<form>`, e os dois campos viajam no POST, com ou sem JavaScript.
//   - armadilha: fora da tela por posição (não `display: none`: robô que ignora CSS a vê do mesmo jeito), `aria-hidden`, fora da ordem de
//     tabulação, sem preenchimento automático; o rótulo é neutro. Quem a preenche é recusado.
//   - ficha: o instante e a assinatura; recusada se ausente, forjada, nova demais ou velha demais. Quando o servidor recusa, devolve uma ficha
//     NOVA no estado da ação (`fichaNova`) e `useFichaDeTempo` a passa a usar: sem isso a pessoa que esperou demais (aba aberta há mais de 2 h)
//     reenviaria a MESMA ficha vencida para sempre. O texto digitado não é tocado.
// `escopo` só distingue o `id` da armadilha ("cadastro", "entrar", "proposta" ou "retorno").
const FORA_DA_TELA = {
  position: "absolute",
  left: "-10000px",
  top: "auto",
  width: "1px",
  height: "1px",
  overflow: "hidden",
} as const;

/**
 * A ficha em vigor: a da página até o servidor devolver uma nova, e dali em diante a mais recente devolvida. O estado seguinte da ação sem
 * `fichaNova` (outro erro, por exemplo) não a descarta.
 */
export function useFichaDeTempo(inicial: string, nova?: string): string {
  const [ficha, setFicha] = useState(inicial);
  if (nova && nova !== ficha) setFicha(nova);
  return ficha;
}

export function CamposDeHumano({ escopo, ficha }: { escopo: string; ficha: string }) {
  return (
    <>
      {/* `sr-only` (recorte por técnica, a mesma do texto só para leitor de tela) junto da posição fora da tela: as varreduras de reflow
          e de alvo de toque tratam `.sr-only` como recortado de propósito; sem a classe, o `overflow: hidden` de 1 px sobre o rótulo e o
          campo (175 px de conteúdo) era medido como texto cortado. A posição continua fora da tela e o `aria-hidden` esconde do leitor. */}
      <div aria-hidden="true" className="sr-only" style={FORA_DA_TELA} data-slot="armadilha">
        <label htmlFor={`${escopo}-${CAMPO_DA_ARMADILHA}`}>Deixe em branco</label>
        <input
          id={`${escopo}-${CAMPO_DA_ARMADILHA}`}
          type="text"
          name={CAMPO_DA_ARMADILHA}
          defaultValue=""
          tabIndex={-1}
          autoComplete="off"
        />
      </div>
      <input type="hidden" name={CAMPO_DA_FICHA} value={ficha} readOnly />
    </>
  );
}
