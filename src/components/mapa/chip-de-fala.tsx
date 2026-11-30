import { RESULTADO } from "@/modules/mapa/textos";

// Chip de fala (MAPA-02, D-10; UI-SPEC "Componentes próprios novos"): contorno sólido para fala
// de Jesus, tracejado para fala parcial (a gramática de "aproximado" da Fase 1), nada quando o
// versículo não tem fala. A marcação é aproximada e o texto sempre o diz — cor nunca é o único
// sinal. Só <span>, como os demais chips da fase.

export type EstadoDaFala = "jesus" | "parcial" | "nao";

const BASE =
  "text-label inline-flex w-fit max-w-full items-center rounded-sm border px-2 py-1 whitespace-normal [overflow-wrap:anywhere]";

export function ChipDeFala({ estado }: { estado: EstadoDaFala }) {
  if (estado === "nao") return null;
  if (estado === "parcial") {
    return (
      <span
        data-slot="chip-de-fala"
        data-fala="parcial"
        className={`${BASE} border-dashed border-ink-muted text-ink`}
      >
        {RESULTADO.chipFalaParcial}
      </span>
    );
  }
  return (
    <span data-slot="chip-de-fala" data-fala="jesus" className={`${BASE} border-ink text-ink`}>
      {RESULTADO.chipFalaDeJesus}
    </span>
  );
}
