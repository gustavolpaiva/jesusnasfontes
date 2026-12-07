import { CircleCheck, CircleDashed, CircleX } from "lucide-react";
import { Algarismos } from "@/components/ui/algarismos";
import { Badge } from "@/components/ui/badge";
import type { PropostaDoEstudante } from "@/modules/propostas-de-fonte/minhas";
import { ROTULO_DA_SITUACAO, type SituacaoDaProposta } from "@/modules/propostas-de-fonte/situacao";
import { CRITERIO_DE_ACEITE_PROVISORIO } from "@/modules/propostas-de-fonte/textos";

// A lista das PRÓPRIAS Propostas (PROP-05; AD5-06, AD5-07; UI-SPEC Tela 2). Componente de servidor: recebe o que `listarMinhasPropostas`
// já filtrou (RLS) e só apresenta. Tudo o que vem da Proposta e da decisão (título, autor, edição, motivo da decisão) é dado pessoal e
// não confiável: entra só como texto React, nunca como marcação, e não vai a log, erro nem URL. O item não tem `<a>`: o endereço
// que o Estudante informou não é exibido nem vira ligação, e a decisão não mostra quem decidiu nem a tarefa de ficha.

const ROTULO_DO_MOTIVO = "Motivo da decisão";

const FUSO = "America/Sao_Paulo";
const DIA_E_MES = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "long",
  timeZone: FUSO,
});
const ANO = new Intl.DateTimeFormat("pt-BR", { year: "numeric", timeZone: FUSO });

/** "5 de março", e " de 2025" só quando o ano não é o corrente (em Brasília). Sem sigla de fuso. Entrada inválida: `null`. */
function diaEMes(iso: string, agora: Date): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const base = DIA_E_MES.format(d);
  return ANO.format(d) === ANO.format(agora) ? base : `${base} de ${ANO.format(d)}`;
}

function Selo({ situacao }: { situacao: SituacaoDaProposta }) {
  const rotulo = ROTULO_DA_SITUACAO[situacao];
  const leitor = <span className="sr-only">Situação: </span>;
  if (situacao === "pendente") {
    return (
      <Badge variant="preparacao" data-slot="selo-de-situacao">
        <CircleDashed aria-hidden="true" className="size-4" />
        {leitor}
        {rotulo}
      </Badge>
    );
  }
  if (situacao === "aprovada") {
    return (
      <Badge className="bg-ink text-paper" data-slot="selo-de-situacao">
        <CircleCheck aria-hidden="true" className="size-4" />
        {leitor}
        {rotulo}
      </Badge>
    );
  }
  return (
    <Badge data-slot="selo-de-situacao">
      <CircleX aria-hidden="true" className="size-4" />
      {leitor}
      {rotulo}
    </Badge>
  );
}

export function ListaDasMinhas({
  propostas,
  agora = new Date(),
}: {
  propostas: readonly PropostaDoEstudante[];
  agora?: Date;
}) {
  return (
    <ol className="flex flex-col border-t border-border" data-slot="lista-das-minhas">
      {propostas.map((p) => {
        const enviada = diaEMes(p.criadaEm, agora);
        const decidida = p.decisao ? diaEMes(p.decisao.decididaEm, agora) : null;
        return (
          <li
            key={p.id}
            data-slot="proposta-minha"
            data-situacao={p.situacao}
            className="flex flex-col gap-3 border-b border-border py-4"
          >
            <div className="flex flex-col gap-1">
              <h2 className="text-ui font-semibold [overflow-wrap:anywhere]">{p.titulo}</h2>
              <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
                {p.autor} · {p.edicao}
              </p>
            </div>
            <Selo situacao={p.situacao} />
            {p.situacao === "aprovada" ? (
              <p className="text-meta text-ink-muted">{CRITERIO_DE_ACEITE_PROVISORIO}</p>
            ) : null}
            <p className="text-meta text-ink-muted">
              {enviada ? (
                <Algarismos>Enviada em {enviada}</Algarismos>
              ) : (
                "Data de envio indisponível"
              )}
              {decidida ? (
                <>
                  {" · "}
                  <Algarismos>Decidida em {decidida}</Algarismos>
                </>
              ) : null}
            </p>
            {p.decisao ? (
              <div className="flex flex-col gap-1" data-slot="motivo-da-decisao">
                <p className="text-label">{ROTULO_DO_MOTIVO}</p>
                <p className="text-leitura whitespace-pre-line [overflow-wrap:anywhere]">
                  {p.decisao.motivo}
                </p>
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
