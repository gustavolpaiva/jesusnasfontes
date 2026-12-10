import { CircleCheck, CircleDashed, CircleX, FileText } from "lucide-react";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/estado/empty-state";
import { Badge } from "@/components/ui/badge";
import { CREDITO_NO_ADMIN } from "@/modules/credito-de-fonte/textos";
import type { Filtro, PropostaNaFila } from "@/modules/propostas-de-fonte/admin-leitura";
import { ROTULO_DA_SITUACAO } from "@/modules/propostas-de-fonte/situacao";

// A fila de Propostas do Admin (PROP-03; AD5-04, AD5-07; UI-SPEC Tela 3), SÓ LEITURA. Tudo o que vem da Proposta (autor, título,
// edição, motivo, endereço, motivo da decisão) é texto de terceiro: entra só como texto React, nunca como HTML. O endereço é texto
// em fonte de código, SEM `<a>`, sem `href`, sem botão de abrir: o Admin o copia e confere por conta própria. O Estudante aparece só
// pelo identificador curto. As ações de decisão (plano 05-18) entram pelo ponto de extensão `renderAcoes`.

const ROTULO_DO_ENDERECO = "Endereço informado (o sistema não o abre)";
const SEM_ENDERECO = "Nenhum endereço informado.";
const SELO_DA_TAREFA = "Tarefa de ficha em rascunho";
const LER_O_MOTIVO = "Ler o motivo completo";
/** Acima disto o motivo pode passar de 6 linhas: ganha o recorte e o gatilho. */
const MOTIVO_LONGO = 300;

const ORIGEM_EM_PALAVRAS = {
  formulario: "Pelo formulário",
  assistente: "Pela oferta do Assistente",
} as const;

const VAZIO: Record<Filtro, { titulo: string; descricao: string }> = {
  pendentes: {
    titulo: "Nenhuma Proposta pendente",
    descricao: "Quando um Estudante propuser uma Fonte, ela aparece aqui.",
  },
  aprovadas: { titulo: "Nenhuma Proposta aprovada ainda.", descricao: "" },
  recusadas: { titulo: "Nenhuma Proposta recusada ainda.", descricao: "" },
};

const FUSO = "America/Sao_Paulo";
const DIA_E_HORA = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: FUSO,
});
const SO_DIA = new Intl.DateTimeFormat("pt-BR", { day: "numeric", month: "long", timeZone: FUSO });

/** O instante vem do banco como texto (`2026-12-07 10:00:00.5+00`): normaliza para ISO e escreve em horário de Brasília. */
function instante(texto: string): Date | null {
  const iso = texto.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}
function partes(f: Intl.DateTimeFormat, d: Date): Record<string, string> {
  return Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
}
function enviadaEm(texto: string): string {
  const d = instante(texto);
  if (!d) return "Enviada em data desconhecida";
  const p = partes(DIA_E_HORA, d);
  return `Enviada em ${p.day} de ${p.month} às ${p.hour}:${p.minute}`;
}
function decididaEm(texto: string): string {
  const d = instante(texto);
  if (!d) return "Decidida em data desconhecida";
  const p = partes(SO_DIA, d);
  return `Decidida em ${p.day} de ${p.month}`;
}

function Selo({ situacao }: { situacao: PropostaNaFila["situacao"] }) {
  const rotulo = ROTULO_DA_SITUACAO[situacao];
  if (situacao === "pendente") {
    return (
      <Badge variant="preparacao" data-slot="selo-de-situacao">
        <CircleDashed aria-hidden="true" className="size-4" />
        {rotulo}
      </Badge>
    );
  }
  if (situacao === "aprovada") {
    return (
      <Badge className="bg-ink text-paper" data-slot="selo-de-situacao">
        <CircleCheck aria-hidden="true" className="size-4" />
        {rotulo}
      </Badge>
    );
  }
  return (
    <Badge data-slot="selo-de-situacao">
      <CircleX aria-hidden="true" className="size-4" />
      {rotulo}
    </Badge>
  );
}

function Motivo({ texto }: { texto: string }) {
  const longo = texto.length > MOTIVO_LONGO;
  return (
    <div className="group flex flex-col gap-1" data-slot="motivo-da-proposta">
      <p
        className={`text-leitura whitespace-pre-line [overflow-wrap:anywhere] ${longo ? "line-clamp-6 group-has-[details[open]]:line-clamp-none" : ""}`}
      >
        {texto}
      </p>
      {longo ? (
        <details>
          <summary className="text-ui inline-flex min-h-11 cursor-pointer items-center underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {LER_O_MOTIVO}
          </summary>
        </details>
      ) : null}
    </div>
  );
}

type Props = {
  propostas: PropostaNaFila[];
  filtro: Filtro;
  /** O plano 05-18 preenche com os botões de decisão das pendentes; sem ele, a lista é só leitura. */
  renderAcoes?: (proposta: PropostaNaFila) => ReactNode;
  /** O botão de remover o crédito pedido (só quando há nome); a fila continua só leitura sem ele. */
  renderCredito?: (proposta: PropostaNaFila) => ReactNode;
};

export function ListaDePropostas({ propostas, filtro, renderAcoes, renderCredito }: Props) {
  if (propostas.length === 0) {
    const vazio = VAZIO[filtro];
    return <EmptyState titulo={vazio.titulo} descricao={vazio.descricao} />;
  }
  return (
    <ol className="flex flex-col border-t border-border" data-slot="lista-de-propostas">
      {propostas.map((p) => (
        <li
          key={p.id}
          data-slot="proposta-da-fila"
          data-proposta={p.id}
          data-situacao={p.situacao}
          className="flex flex-col gap-3 border-b border-border py-4"
        >
          <div className="flex flex-col gap-1">
            <h2 className="text-leitura font-semibold [overflow-wrap:anywhere]">{p.titulo}</h2>
            <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
              {p.autor} · {p.edicao}
            </p>
          </div>
          <p className="text-meta text-ink-muted">
            Proposta de <code className="font-mono [overflow-wrap:anywhere]">{p.idCurto}</code>
            {" · "}
            {enviadaEm(p.criadaEm)}
            {" · "}
            {ORIGEM_EM_PALAVRAS[p.origem]}
          </p>
          <Motivo texto={p.motivo} />
          <div className="flex flex-col gap-1" data-slot="linha-do-endereco">
            <span className="text-label text-ink-muted">{ROTULO_DO_ENDERECO}</span>
            {p.endereco ? (
              <code className="text-ui font-mono [overflow-wrap:anywhere]" data-slot="endereco">
                {p.endereco}
              </code>
            ) : (
              <span className="text-ui">{SEM_ENDERECO}</span>
            )}
          </div>
          <div className="flex flex-col gap-1" data-slot="credito-pedido">
            <span className="text-label text-ink-muted">{CREDITO_NO_ADMIN.rotulo}</span>
            {p.creditoNome !== null ? (
              <div className="flex flex-wrap items-center gap-2">
                {/* O nome é texto de terceiro: só como texto React, nunca como HTML nem ligação. */}
                <span className="text-ui [overflow-wrap:anywhere]" data-slot="credito-nome">
                  {p.creditoNome}
                </span>
                {renderCredito ? renderCredito(p) : null}
              </div>
            ) : (
              <span className="text-ui" data-slot="credito-nome">
                {CREDITO_NO_ADMIN.anonimo}
              </span>
            )}
          </div>
          {p.decisao ? (
            <div className="flex flex-col gap-2" data-slot="decisao-da-proposta">
              <div className="flex flex-wrap items-center gap-2">
                <Selo situacao={p.situacao} />
                <span className="text-meta text-ink-muted">{decididaEm(p.decisao.decididaEm)}</span>
                {p.tarefaDeFicha ? (
                  <Badge variant="preparacao" data-slot="selo-da-tarefa">
                    <FileText aria-hidden="true" className="size-4" />
                    {SELO_DA_TAREFA}
                  </Badge>
                ) : null}
              </div>
              <p className="text-leitura whitespace-pre-line [overflow-wrap:anywhere]">
                <span className="text-label text-ink-muted">Motivo da decisão. </span>
                {p.decisao.motivo}
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Selo situacao={p.situacao} />
              {renderAcoes ? renderAcoes(p) : null}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
