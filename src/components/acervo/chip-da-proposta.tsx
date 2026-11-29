import { TriangleAlert } from "lucide-react";
import { ChipEstado } from "@/components/acervo/chip-estado";
import { ROTULO_DO_GRAU } from "@/components/acervo/selo-grau";
import { Badge } from "@/components/ui/badge";
import type { EstadoDaProposta, GrauDeCerteza } from "@/modules/acervo/estado-da-proposta";
import { MARCA_DO_ADMIN_GRAU_PUBLICADO_POR_IA } from "@/modules/acervo/rotulo-revisada-por-ia";

// O estado de uma proposta de Grau na lista do Admin (UI-SPEC tela 13): SEMPRE texto mais forma, nunca só cor.
//   Pendente                 contorno tracejado, só a palavra
//   Aprovada: {Grau}         contorno sólido com `check`
//   Aguardando ficha         contorno tracejado com `triangle-alert`
//   Texto mudou              contorno tracejado com `triangle-alert`
//   Grau publicado como revisado por IA   marca à parte, ao lado do estado (texto de Admin, D-25): o estado de sempre não muda
export function ChipDaProposta({
  estado,
  grauAprovado,
  publicadaIa = false,
}: {
  estado: EstadoDaProposta;
  grauAprovado: GrauDeCerteza | null;
  publicadaIa?: boolean;
}) {
  return (
    <>
      <ChipDoEstado estado={estado} grauAprovado={grauAprovado} />
      {publicadaIa ? (
        <ChipEstado
          tom="pendente"
          className="max-w-full whitespace-normal text-left [overflow-wrap:anywhere]"
        >
          <span data-slot="marca-publicada-por-ia">{MARCA_DO_ADMIN_GRAU_PUBLICADO_POR_IA}</span>
        </ChipEstado>
      ) : null}
    </>
  );
}

function ChipDoEstado({
  estado,
  grauAprovado,
}: {
  estado: EstadoDaProposta;
  grauAprovado: GrauDeCerteza | null;
}) {
  switch (estado) {
    case "pendente":
      return <ChipEstado tom="pendente">Pendente</ChipEstado>;
    case "aprovada":
      return (
        <ChipEstado tom="concluido">
          {grauAprovado ? `Aprovada: ${ROTULO_DO_GRAU[grauAprovado]}` : "Aprovada"}
        </ChipEstado>
      );
    case "aguardando-ficha":
    case "texto-mudou":
      return (
        <Badge variant="preparacao" data-slot="chip-estado" data-tom="atencao-tracejada">
          <TriangleAlert aria-hidden="true" strokeWidth={2} className="size-3.5 shrink-0" />
          {estado === "texto-mudou" ? "Texto mudou" : "Aguardando ficha"}
        </Badge>
      );
  }
}
