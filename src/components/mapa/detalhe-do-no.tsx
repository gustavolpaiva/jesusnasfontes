import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { OrigemDaLigacao } from "@/components/mapa/origem-da-ligacao";
import { Button } from "@/components/ui/button";
import type { NoDaVisao } from "@/modules/mapa/nos-da-visao";
import { DESENHO } from "@/modules/mapa/textos";

// O detalhe do nó selecionado no desenho (plano 03-44; MAPA-07, D-22; 03-UI-SPEC §6, item 7): tocar num
// nó SELECIONA, não navega. A região é `aria-live="polite"` e fica sempre na página (vazia sem
// seleção) para o leitor de tela anunciar a troca: "{nome} selecionado, {tipo}, {origem}". O nome é
// dado não confiável e entra como texto. O link "Abrir {nome}" tem 44 px e é o único controle.

export function DetalheDoNo({ no }: { no: NoDaVisao | null }) {
  return (
    <div data-slot="detalhe-do-no" aria-live="polite" className="flex flex-col items-start gap-2">
      {no ? (
        <>
          <p className="text-ui font-semibold [overflow-wrap:anywhere]">
            {no.rotulo}
            <span className="sr-only"> {DESENHO.detalheSelecionado("").trim()},</span>
          </p>
          <p className="text-meta text-ink-muted">
            {no.tipoLegivel}
            <span className="sr-only">,</span>
          </p>
          <OrigemDaLigacao {...no.chip} />
          <Button asChild variant="secondary">
            <Link href={no.href}>
              {DESENHO.detalheAbrir(no.rotulo)}
              <ArrowRight aria-hidden="true" strokeWidth={1.5} />
            </Link>
          </Button>
        </>
      ) : null}
    </div>
  );
}
