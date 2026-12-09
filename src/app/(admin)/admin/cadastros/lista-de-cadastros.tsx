import { CircleCheck, CircleDashed, CircleX, Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { EmptyState } from "@/components/estado/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type {
  CadastroNaFila,
  Filtro,
} from "@/modules/identidade/cadastro-aberto/moderacao-leitura";

// A fila de moderação do cadastro aberto (ABRE-05; AD6-27; UI-SPEC Tela 7), SÓ LEITURA. O e-mail NUNCA está no HTML da lista: a linha
// aberta por `?ver=<id curto>` é a única que o recebe (`emailDaLinha`), como texto simples em fonte de código, sem `mailto:` nem
// link, e nunca em atributo, `title` ou `aria-label`. O motivo da decisão é texto do Admin (entra só como texto React).

const VAZIO: Record<Filtro, { titulo: string; descricao: string }> = {
  aguardando: {
    titulo: "Nenhum cadastro aguardando",
    descricao: "Quando uma pessoa pedir uma conta e confirmar o e-mail, ela aparece aqui.",
  },
  aprovadas: { titulo: "Nenhum cadastro aprovado ainda.", descricao: "" },
  recusadas: { titulo: "Nenhum cadastro recusado ainda.", descricao: "" },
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
function entrouEm(texto: string): string {
  const d = instante(texto);
  if (!d) return "Entrou em data desconhecida";
  const p = partes(DIA_E_HORA, d);
  return `Entrou em ${p.day} de ${p.month} às ${p.hour}:${p.minute}`;
}
function decididoEm(texto: string): string {
  const d = instante(texto);
  if (!d) return "Decidido em data desconhecida";
  const p = partes(SO_DIA, d);
  return `Decidido em ${p.day} de ${p.month}`;
}

function Selo({ filtro }: { filtro: Filtro }) {
  if (filtro === "aguardando") {
    return (
      <Badge variant="preparacao" data-slot="selo-de-cadastro">
        <CircleDashed aria-hidden="true" className="size-4" />
        Aguardando
      </Badge>
    );
  }
  if (filtro === "aprovadas") {
    return (
      <Badge className="bg-ink text-paper" data-slot="selo-de-cadastro">
        <CircleCheck aria-hidden="true" className="size-4" />
        Aprovada
      </Badge>
    );
  }
  return (
    <Badge data-slot="selo-de-cadastro">
      <CircleX aria-hidden="true" className="size-4" />
      Recusada
    </Badge>
  );
}

type Props = {
  cadastros: CadastroNaFila[];
  filtro: Filtro;
  /** Id curto da linha cujo e-mail está aberto, e o e-mail dela (os dois juntos, ou nenhum). */
  aberta: { idCurto: string; email: string } | null;
  /** O endereço da fila, com ou sem `?ver=`. */
  hrefDaLinha: (idCurto: string | null) => string;
  renderAcoes?: (cadastro: CadastroNaFila) => ReactNode;
};

export function ListaDeCadastros({ cadastros, filtro, aberta, hrefDaLinha, renderAcoes }: Props) {
  if (cadastros.length === 0) {
    const vazio = VAZIO[filtro];
    return <EmptyState titulo={vazio.titulo} descricao={vazio.descricao} />;
  }
  return (
    <ol className="flex flex-col border-t border-border" data-slot="lista-de-cadastros">
      {cadastros.map((c) => {
        const mostrando = aberta !== null && aberta.idCurto === c.idCurto;
        return (
          <li
            key={c.id}
            data-slot="cadastro-da-fila"
            data-cadastro={c.idCurto}
            data-situacao={filtro}
            className="flex flex-col gap-3 border-b border-border py-4"
          >
            <h2 className="text-ui font-semibold">
              Cadastro <code className="font-mono">{c.idCurto}</code>
            </h2>
            <p className="text-meta text-ink-muted">{entrouEm(c.criadoEm)}</p>
            <div className="flex flex-col gap-2" data-slot="linha-do-email">
              {mostrando ? (
                <code
                  className="text-ui font-mono [overflow-wrap:anywhere]"
                  data-slot="email-do-cadastro"
                >
                  {aberta.email}
                </code>
              ) : (
                <span className="text-meta text-ink-muted">E-mail oculto ••••••••</span>
              )}
              <div>
                <Button asChild variant="ghost" className="min-h-11">
                  <Link
                    href={hrefDaLinha(mostrando ? null : c.idCurto)}
                    scroll={false}
                    data-slot={mostrando ? "ocultar-email" : "mostrar-email"}
                  >
                    {mostrando ? (
                      <EyeOff aria-hidden="true" className="size-4" />
                    ) : (
                      <Eye aria-hidden="true" className="size-4" />
                    )}
                    {mostrando ? "Ocultar e-mail" : "Mostrar e-mail"}
                  </Link>
                </Button>
              </div>
            </div>
            {filtro === "aguardando" ? (
              <div className="flex flex-wrap items-center gap-2">
                <Selo filtro={filtro} />
                {renderAcoes ? renderAcoes(c) : null}
              </div>
            ) : (
              <div className="flex flex-col gap-2" data-slot="decisao-do-cadastro">
                <div className="flex flex-wrap items-center gap-2">
                  <Selo filtro={filtro} />
                  {c.moderadoEm ? (
                    <span className="text-meta text-ink-muted">{decididoEm(c.moderadoEm)}</span>
                  ) : null}
                </div>
                {c.motivo ? (
                  <p className="text-leitura whitespace-pre-line [overflow-wrap:anywhere]">
                    <span className="text-label text-ink-muted">Motivo da decisão. </span>
                    {c.motivo}
                  </p>
                ) : null}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
