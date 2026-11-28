import {
  AVISO_EDICAO_E_PAGINAS,
  ROTULO_REVISADA_POR_IA,
} from "@/modules/acervo/rotulo-revisada-por-ia";

// O rótulo do que foi proposto e revisado por IA e publicado sem conferência humana (D-25). Usa a gramática de "ainda
// não confirmado" do UI-SPEC (contorno tracejado, como o chip "Fonte em preparação") e NUNCA o ícone de `check` da
// verificada: a distinção não depende de cor e a palavra "verificada" não aparece aqui. Só `span`: o rótulo também vive
// dentro do painel da Citação, que mora dentro de um parágrafo (HTML inválido vira erro de hidratação).
//
// Sem `cn`: o tailwind-merge toma `text-label` (tamanho) e `text-ink-muted` (cor) por duas cores e descarta a primeira.

export function RotuloRevisadaPorIa({ aviso = false }: { aviso?: boolean }) {
  return (
    <span data-slot="revisada-por-ia" className="flex flex-col gap-1">
      <span
        data-slot="rotulo-revisada-por-ia"
        className="text-label block w-fit max-w-full rounded-sm border border-dashed border-ink-muted px-2 py-1 text-ink-muted [overflow-wrap:anywhere]"
      >
        {ROTULO_REVISADA_POR_IA}
      </span>
      {aviso ? (
        <span data-slot="aviso-edicao-e-paginas" className="text-meta block text-ink-muted">
          {AVISO_EDICAO_E_PAGINAS}
        </span>
      ) : null}
    </span>
  );
}
