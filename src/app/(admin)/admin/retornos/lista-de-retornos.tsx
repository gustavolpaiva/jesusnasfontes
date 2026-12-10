import { CircleCheck, CircleDashed, CircleX } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/estado/empty-state";
import { Badge } from "@/components/ui/badge";
import type { Filtro, RetornoNaFila } from "@/modules/retornos/admin-leitura";
import { rotaDaMarca } from "@/modules/retornos/marca";
import { SELOS } from "@/modules/retornos/situacao";
import { MENSAGENS_DA_FILA, ROTULO_DO_ALVO, ROTULO_DO_TIPO } from "@/modules/retornos/textos";

// A fila de Retornos do Admin (RET-04; AD6-03, AD6-35; UI-SPEC Tela 3), SÓ LEITURA. Tudo o que vem do Retorno (texto, referência,
// motivo da decisão) é texto de terceiro: entra só como texto React, nunca como HTML. A referência é texto em fonte de código; só o token
// fechado de `marca.ts` ganha um link INTERNO, montado lá (nunca `href` de texto do Estudante). O Estudante aparece só pelo identificador curto (8 hex). As ações de decisão (plano 06-17) entram por `renderAcoes`.

const ROTULO_DA_REFERENCIA = "Referência informada (texto)";
const SEM_REFERENCIA = "Nenhuma referência informada.";
const LER_O_TEXTO = "Ler o texto completo";
const ABRIR_O_CONTEUDO = "Abrir o conteúdo marcado";
/** Acima disto o texto pode passar de 6 linhas: ganha o recorte e o gatilho. */
const TEXTO_LONGO = 300;

const VAZIO: Record<Filtro, { titulo: string; descricao: string }> = {
  pendentes: {
    titulo: MENSAGENS_DA_FILA.vaziaPendentesTitulo,
    descricao: MENSAGENS_DA_FILA.vaziaPendentesDescricao,
  },
  acatados: { titulo: MENSAGENS_DA_FILA.vaziaAcatados, descricao: "" },
  recusados: { titulo: MENSAGENS_DA_FILA.vaziaRecusados, descricao: "" },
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
function enviadoEm(texto: string): string {
  const d = instante(texto);
  if (!d) return "Enviado em data desconhecida";
  const p = partes(DIA_E_HORA, d);
  return `Enviado em ${p.day} de ${p.month} às ${p.hour}:${p.minute}`;
}
function decididoEm(texto: string): string {
  const d = instante(texto);
  if (!d) return "Decidido em data desconhecida";
  const p = partes(SO_DIA, d);
  return `Decidido em ${p.day} de ${p.month}`;
}

function Selo({ situacao }: { situacao: RetornoNaFila["situacao"] }) {
  const rotulo = SELOS[situacao].rotulo;
  if (situacao === "pendente") {
    return (
      <Badge variant="preparacao" data-slot="selo-de-situacao">
        <CircleDashed aria-hidden="true" className="size-4" />
        {rotulo}
      </Badge>
    );
  }
  if (situacao === "acatado") {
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

/**
 * O link ao conteúdo marcado pelo "Informar um erro": só aparece quando a referência é EXATAMENTE um token de `marca.ts`, e a rota
 * é montada ali, no servidor, de partes validadas (rota interna fixa). Referência escrita à mão nunca vira link.
 */
function ConteudoMarcado({ marca }: { marca: string | null }) {
  const rota = rotaDaMarca(marca);
  if (!rota) return null;
  return (
    <Link
      href={rota}
      data-slot="conteudo-marcado"
      className="text-ui inline-flex min-h-11 w-fit items-center underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {ABRIR_O_CONTEUDO}
    </Link>
  );
}

function Texto({ texto }: { texto: string }) {
  const longo = texto.length > TEXTO_LONGO;
  return (
    <div className="group flex flex-col gap-1" data-slot="texto-do-retorno">
      <p
        className={`text-leitura whitespace-pre-line [overflow-wrap:anywhere] ${longo ? "line-clamp-6 group-has-[details[open]]:line-clamp-none" : ""}`}
      >
        {texto}
      </p>
      {longo ? (
        <details>
          <summary className="text-ui inline-flex min-h-11 cursor-pointer items-center underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {LER_O_TEXTO}
          </summary>
        </details>
      ) : null}
    </div>
  );
}

type Props = {
  retornos: RetornoNaFila[];
  filtro: Filtro;
  /** O plano 06-17 preenche com os botões de decisão das pendentes; sem ele, a lista é só leitura. */
  renderAcoes?: (retorno: RetornoNaFila) => ReactNode;
};

export function ListaDeRetornos({ retornos, filtro, renderAcoes }: Props) {
  if (retornos.length === 0) {
    const vazio = VAZIO[filtro];
    return <EmptyState titulo={vazio.titulo} descricao={vazio.descricao} />;
  }
  return (
    <ol className="flex flex-col border-t border-border" data-slot="lista-de-retornos">
      {retornos.map((r) => (
        <li
          key={r.id}
          data-slot="retorno-da-fila"
          data-retorno={r.id}
          data-situacao={r.situacao}
          className="flex flex-col gap-3 border-b border-border py-4"
        >
          <h2 className="text-ui font-semibold [overflow-wrap:anywhere]">
            {ROTULO_DO_TIPO[r.tipo]} · {ROTULO_DO_ALVO[r.alvo]}
          </h2>
          <p className="text-meta text-ink-muted">
            Retorno de <code className="font-mono [overflow-wrap:anywhere]">{r.idCurto}</code>
            {" · "}
            {enviadoEm(r.criadoEm)}
          </p>
          <Texto texto={r.texto} />
          <div className="flex flex-col gap-1" data-slot="linha-da-referencia">
            <span className="text-label text-ink-muted">{ROTULO_DA_REFERENCIA}</span>
            {r.referencia ? (
              <code className="text-ui font-mono [overflow-wrap:anywhere]" data-slot="referencia">
                {r.referencia}
              </code>
            ) : (
              <span className="text-ui">{SEM_REFERENCIA}</span>
            )}
            <ConteudoMarcado marca={r.referencia} />
          </div>
          {r.decisao ? (
            <div className="flex flex-col gap-2" data-slot="decisao-do-retorno">
              <div className="flex flex-wrap items-center gap-2">
                <Selo situacao={r.situacao} />
                <span className="text-meta text-ink-muted">{decididoEm(r.decisao.decididoEm)}</span>
              </div>
              <p className="text-leitura whitespace-pre-line [overflow-wrap:anywhere]">
                <span className="text-label text-ink-muted">Motivo da decisão. </span>
                {r.decisao.motivo}
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Selo situacao={r.situacao} />
              {renderAcoes ? renderAcoes(r) : null}
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
