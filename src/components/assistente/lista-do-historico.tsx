import { ListaDeAfirmacoes } from "@/components/assistente/estados-do-assistente";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Algarismos } from "@/components/ui/algarismos";
import type { ItemDoHistorico } from "@/modules/assistente/historico";
import { PESSOAL, RESPOSTA, ROTULO_DE_IA, SEM_FONTE } from "@/modules/assistente/textos";

// A lista do histórico do Estudante (plano 04-27; UI-SPEC "Tela 3"; ASST-14; T-04-61, T-04-77). Componente de SERVIDOR: recebe os itens que
// `lerHistorico` já filtrou (só do Estudante da sessão, só os últimos 90 dias, no SQL) e os mostra, do mais novo ao mais antigo, num `Accordion`
// de gatilho de 56 px. Cada gatilho traz a PERGUNTA (até duas linhas) e a data e a hora em horário de Brasília; aberto, o item mostra a resposta
// JÁ VALIDADA, sem o Mapa (o histórico mostra o que foi respondido, não refaz a consulta), e até quando ela fica guardada.
//
// A pergunta, a afirmação, a Citação e a Divergência são dado pessoal ou de terceiros: entram só como texto React escapado, nunca como
// marcação, e nada daqui vai a URL, a título nem a log. Crise não existe aqui (nunca foi guardada, AD-05). Os textos fixos vêm de
// `modules/assistente/textos.ts`. Nenhum id de elemento é fixo: vários itens abertos ao mesmo tempo não repetem `id`.

const FUSO = "America/Sao_Paulo";
const SO_DATA = new Intl.DateTimeFormat("pt-BR", {
  timeZone: FUSO,
  day: "numeric",
  month: "long",
  year: "numeric",
});
const SO_HORA = new Intl.DateTimeFormat("pt-BR", {
  timeZone: FUSO,
  hour: "2-digit",
  minute: "2-digit",
});

const ORDEM_DAS_TRADICOES = ["catolica", "ortodoxa", "protestante"] as const;
const MS_POR_DIA = 86_400_000;

const TEXTOS = {
  perguntaPessoal: "Pergunta pessoal",
  guardadaAte: "Guardada até",
} as const;

/** "3 de dezembro de 2026, 14:05", em Brasília (nunca UTC, nunca deslocamento fixo). */
function dataEHoraEmBrasilia(data: Date): string {
  return `${SO_DATA.format(data)}, ${SO_HORA.format(data)}`;
}

function RotuloDeIa() {
  return (
    <p
      data-slot="rotulo-de-ia"
      className="text-label w-fit max-w-full rounded-sm border border-dashed border-ink-muted px-2 py-1 text-ink-muted [overflow-wrap:anywhere]"
    >
      {ROTULO_DE_IA}
    </p>
  );
}

function Descartadas({ n }: { n: number }) {
  if (n <= 0) return null;
  return <p className="text-meta text-ink-muted">{RESPOSTA.parcial(n)}</p>;
}

function Divergencias({
  resposta,
}: {
  resposta: Extract<ItemDoHistorico["resposta"], { estado: "pessoal" }>;
}) {
  const leituras = resposta.divergencias.flatMap((d) => d.leituras);
  const ordenadas = ORDEM_DAS_TRADICOES.flatMap((t) => leituras.filter((l) => l.tradicao === t));
  return (
    <div className="flex flex-col gap-2">
      <p className="text-label">{PESSOAL.divergencias}</p>
      {resposta.semLeituraConfessional || ordenadas.length === 0 ? (
        <p className="text-leitura text-ink-muted [overflow-wrap:anywhere]">{PESSOAL.semLeitura}</p>
      ) : (
        ordenadas.map((l) => (
          <div key={`${l.tradicao}-${l.resumo}`} className="flex flex-col gap-1">
            <p className="text-label text-ink-muted">{PESSOAL.tradicoes[l.tradicao]}</p>
            <p className="text-leitura [overflow-wrap:anywhere]">{l.resumo}</p>
          </div>
        ))
      )}
    </div>
  );
}

function RespostaGuardada({ item }: { item: ItemDoHistorico }) {
  const r = item.resposta;
  switch (r.estado) {
    case "resposta":
      return (
        <div className="flex flex-col gap-4">
          <RotuloDeIa />
          <ListaDeAfirmacoes afirmacoes={r.afirmacoes} />
          <Descartadas n={r.descartadas} />
        </div>
      );
    case "pessoal":
      return (
        <div className="flex flex-col gap-4">
          <RotuloDeIa />
          <p className="text-leitura [overflow-wrap:anywhere]">{PESSOAL.aviso}</p>
          <ListaDeAfirmacoes afirmacoes={r.afirmacoes} />
          <Descartadas n={r.descartadas} />
          <Divergencias resposta={r} />
          <p className="text-meta text-ink-muted">{PESSOAL.decisao}</p>
        </div>
      );
    case "sem_fonte":
      return (
        <div className="flex flex-col gap-2">
          <p className="text-label">{SEM_FONTE.titulo}</p>
          <p className="text-leitura [overflow-wrap:anywhere]">{SEM_FONTE.frase}</p>
          <Descartadas n={r.descartadas} />
        </div>
      );
  }
}

type Props = {
  /** Os itens da página, do mais novo ao mais antigo (a ordem é da leitura, não daqui). */
  itens: readonly ItemDoHistorico[];
  /** Por quantos dias o histórico fica guardado (a constante da leitura): a data de "Guardada até" soma isto à data da pergunta. */
  diasDeRetencao: number;
};

export function ListaDoHistorico({ itens, diasDeRetencao }: Props) {
  return (
    <Accordion type="multiple" data-slot="lista-do-historico" className="border-t border-border">
      {itens.map((item) => {
        const guardadaAte = new Date(item.criadaEm.getTime() + diasDeRetencao * MS_POR_DIA);
        return (
          <AccordionItem key={item.id} value={item.id} data-slot="item-do-historico">
            <AccordionTrigger>
              <span className="flex min-w-0 flex-col gap-1">
                <span
                  data-slot="pergunta-do-historico"
                  className="text-ui line-clamp-2 font-semibold [overflow-wrap:anywhere]"
                >
                  {item.pergunta}
                </span>
                <span className="text-meta text-ink-muted">
                  <time dateTime={item.criadaEm.toISOString()}>
                    <Algarismos>{dataEHoraEmBrasilia(item.criadaEm)}</Algarismos>
                  </time>
                  {item.modo === "pessoal" ? (
                    <span className="text-label ml-2 rounded-sm border border-ink-muted px-2 py-0.5">
                      {TEXTOS.perguntaPessoal}
                    </span>
                  ) : null}
                </span>
              </span>
            </AccordionTrigger>
            <AccordionContent className="flex flex-col gap-4">
              <RespostaGuardada item={item} />
              <p className="text-meta text-ink-muted">
                {TEXTOS.guardadaAte} <Algarismos>{SO_DATA.format(guardadaAte)}</Algarismos>
              </p>
            </AccordionContent>
          </AccordionItem>
        );
      })}
    </Accordion>
  );
}
