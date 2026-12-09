import { CircleCheck, CircleDashed, CircleX } from "lucide-react";
import { Algarismos } from "@/components/ui/algarismos";
import { Badge } from "@/components/ui/badge";
import type { RetornoDoEstudante } from "@/modules/retornos/meus";
import { SELOS, type SituacaoDoRetorno } from "@/modules/retornos/situacao";
import { FRASE_DO_ACATADO, ROTULO_DO_ALVO, ROTULO_DO_TIPO } from "@/modules/retornos/textos";

// A lista dos PRÓPRIOS Retornos (RET-06; AD6-03; UI-SPEC Tela 2). Componente de servidor: recebe o que `listarMeusRetornos` já filtrou
// (RLS) e só apresenta. Referência e motivo da decisão são dados de terceiros: entram só como texto React, nunca como marcação, e não
// vão a log, erro nem URL. O item não tem `<a>`: a referência é texto, nunca ligação. O texto que o Estudante escreveu NÃO é reexibido
// e a decisão não mostra quem decidiu (o módulo nem lê `por`).

const ROTULO_DO_MOTIVO = "Motivo da decisão";

const FUSO = "America/Sao_Paulo";
const DIA_E_MES = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "long",
  timeZone: FUSO,
});
const ANO = new Intl.DateTimeFormat("pt-BR", { year: "numeric", timeZone: FUSO });

/** "5 de março", e " de 2025" só quando o ano não é o corrente (em Brasília). Sem sigla de fuso. Data inválida: `null`. */
function diaEMes(d: Date, agora: Date): string | null {
  if (Number.isNaN(d.getTime())) return null;
  const base = DIA_E_MES.format(d);
  return ANO.format(d) === ANO.format(agora) ? base : `${base} de ${ANO.format(d)}`;
}

/** Selo de situação: a palavra sempre visível; forma distinta em escala de cinza (tracejado, invertido, contorno sólido). */
function Selo({ situacao }: { situacao: SituacaoDoRetorno }) {
  const rotulo = SELOS[situacao].rotulo;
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
  if (situacao === "acatado") {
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

export function ListaDosMeus({
  retornos,
  agora = new Date(),
}: {
  retornos: readonly RetornoDoEstudante[];
  agora?: Date;
}) {
  return (
    <ol className="flex flex-col border-t border-border" data-slot="lista-dos-meus">
      {retornos.map((r) => {
        const enviado = diaEMes(r.criadoEm, agora);
        const decidido = r.decisao ? diaEMes(r.decisao.decididoEm, agora) : null;
        return (
          <li
            key={r.id}
            data-slot="retorno-meu"
            data-situacao={r.situacao}
            className="flex flex-col gap-3 border-b border-border py-4"
          >
            <div className="flex flex-col gap-1">
              <h2 className="text-ui font-semibold [overflow-wrap:anywhere]">
                {ROTULO_DO_TIPO[r.tipo as keyof typeof ROTULO_DO_TIPO] ?? r.tipo} ·{" "}
                {ROTULO_DO_ALVO[r.alvo as keyof typeof ROTULO_DO_ALVO] ?? r.alvo}
              </h2>
              {r.referencia ? (
                <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">{r.referencia}</p>
              ) : null}
            </div>
            <Selo situacao={r.situacao} />
            {r.situacao === "acatado" ? (
              <p className="text-meta text-ink-muted">{FRASE_DO_ACATADO}</p>
            ) : null}
            <p className="text-meta text-ink-muted">
              {enviado ? (
                <Algarismos>Enviado em {enviado}</Algarismos>
              ) : (
                "Data de envio indisponível"
              )}
              {decidido ? (
                <>
                  {" · "}
                  <Algarismos>Decidido em {decidido}</Algarismos>
                </>
              ) : null}
            </p>
            {r.decisao ? (
              <div className="flex flex-col gap-1" data-slot="motivo-da-decisao">
                <p className="text-label">{ROTULO_DO_MOTIVO}</p>
                <p className="text-leitura whitespace-pre-line [overflow-wrap:anywhere]">
                  {r.decisao.motivo}
                </p>
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
