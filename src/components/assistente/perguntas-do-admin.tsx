import { ListaDeAfirmacoes } from "@/components/assistente/estados-do-assistente";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Algarismos } from "@/components/ui/algarismos";
import type { ItemDaLeituraDoAdmin } from "@/modules/assistente/admin-leitura";
import { SEM_FONTE } from "@/modules/assistente/textos";

// As perguntas e respostas dos Estudantes, na leitura do Admin (plano 04-31b; UI-SPEC "Tela 4", seção 4; ASST-15; T-04-87, T-04-88). Componente de
// SERVIDOR: recebe os itens que `lerPerguntasDoAdmin` já filtrou (segundo fator provado no banco, últimos 90 dias no SQL) e os mostra, do mais
// novo ao mais antigo, num `Accordion` de gatilho de 56 px. A pessoa aparece SÓ pelo identificador curto (8 hexadecimais): nunca e-mail nem nome.
//
// A pergunta e a resposta são dado pessoal: entram só como texto React escapado, nunca como marcação, e nada daqui vai a URL, a título nem a log.
// Crise não existe aqui (nunca foi guardada). Nenhum `id` de elemento é fixo: vários itens abertos não repetem `id`.

const FUSO = "America/Sao_Paulo";
const DATA_E_HORA = new Intl.DateTimeFormat("pt-BR", {
  timeZone: FUSO,
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const TEXTOS = {
  estudante: "Estudante",
  modos: { resposta: "Resposta", sem_fonte: "Sem Fonte", pessoal: "Pessoal" },
  perguntaPessoal:
    "Pergunta pessoal: o Estudante também viu o aviso fixo e as Divergências escritas pelo centro.",
} as const;

function Resposta({ item }: { item: ItemDaLeituraDoAdmin }) {
  const r = item.resposta;
  if (r.estado === "sem_fonte") {
    return (
      <div className="flex flex-col gap-2">
        <p className="text-label">{SEM_FONTE.titulo}</p>
        <p className="text-leitura [overflow-wrap:anywhere]">{SEM_FONTE.frase}</p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {r.estado === "pessoal" ? (
        <p className="text-meta text-ink-muted">{TEXTOS.perguntaPessoal}</p>
      ) : null}
      <ListaDeAfirmacoes afirmacoes={r.afirmacoes} />
    </div>
  );
}

export function PerguntasDoAdmin({ itens }: { itens: readonly ItemDaLeituraDoAdmin[] }) {
  return (
    <Accordion type="multiple" data-slot="perguntas-do-admin" className="border-t border-border">
      {itens.map((item) => (
        <AccordionItem key={item.id} value={item.id} data-slot="item-da-leitura-do-admin">
          <AccordionTrigger>
            <span className="flex min-w-0 flex-col gap-1">
              <span
                data-slot="pergunta-da-leitura"
                className="text-ui line-clamp-2 font-semibold [overflow-wrap:anywhere]"
              >
                {item.pergunta}
              </span>
              <span className="text-meta text-ink-muted">
                <span data-slot="estudante-curto">
                  {TEXTOS.estudante} {item.estudante}
                </span>
                {" · "}
                <time dateTime={item.criadaEm.toISOString()}>
                  <Algarismos>{DATA_E_HORA.format(item.criadaEm)}</Algarismos>
                </time>
                {" · "}
                {TEXTOS.modos[item.modo]}
              </span>
            </span>
          </AccordionTrigger>
          <AccordionContent>
            <Resposta item={item} />
          </AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}
