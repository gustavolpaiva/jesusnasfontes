"use client";

import { Check } from "lucide-react";
import { item, livre, marcado } from "@/components/acervo/filtro-nivel";
import { RESULTADO } from "@/modules/mapa/textos";

// A alternância do resultado da busca do Mapa (UI-SPEC tela 3, MAPA-03, D-12): dois botões lado a lado com
// `aria-pressed`, no desenho `item/livre/marcado` do filtro do Acervo (44 px, contorno, preenchimento invertido e
// `check` ao marcar; a seleção nunca depende só de cor). Só existe quando a palavra tem distinção grega: quem
// chama decide. Não faz busca nenhuma: a resposta da ação já traz as duas formas de agrupar.

export type ModoDeAgrupar = "grego" | "passagem";

export function AlternarAgrupamento({
  modo,
  onMudar,
}: {
  modo: ModoDeAgrupar;
  onMudar: (novo: ModoDeAgrupar) => void;
}) {
  const opcoes: { valor: ModoDeAgrupar; rotulo: string }[] = [
    { valor: "grego", rotulo: RESULTADO.alternarPeloGrego },
    { valor: "passagem", rotulo: RESULTADO.alternarPorPassagem },
  ];
  return (
    <div data-slot="alternar-agrupamento" className="flex flex-wrap gap-2">
      {opcoes.map((o) => {
        const ativo = modo === o.valor;
        return (
          <button
            key={o.valor}
            type="button"
            aria-pressed={ativo}
            onClick={() => onMudar(o.valor)}
            className={`${item} cursor-pointer ${ativo ? marcado : livre}`}
          >
            {ativo ? (
              <Check aria-hidden="true" strokeWidth={2} className="size-3 shrink-0" />
            ) : null}
            <span>{o.rotulo}</span>
          </button>
        );
      })}
    </div>
  );
}
