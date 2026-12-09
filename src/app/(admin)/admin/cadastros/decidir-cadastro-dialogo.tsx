"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { semQueda } from "@/lib/sem-queda";
import { MENSAGENS_FICHA } from "@/modules/acervo/painel-fichas";
import {
  decidirCadastro,
  type EstadoDaDecisaoDeCadastro,
  type ResultadoDaDecisaoDeCadastro,
} from "@/modules/identidade/cadastro-aberto/acoes-moderacao";
import { enderecoDoSegundoFator as rotaDoSegundoFator } from "@/modules/identidade/retorno-segundo-fator";
import { semPalavraDeAbertura } from "@/modules/mapa/erros-da-revisao";
import { LIMITES, normalizarTexto } from "@/modules/retornos/campos";
import { mensagemDeCampo } from "@/modules/retornos/textos";

// O diálogo de decisão da fila de cadastros (ABRE-05; AD6-19; UI-SPEC Tela 7). Nenhuma lógica de permissão aqui: a guarda é a da ação e a do
// banco. O motivo digitado fica só no estado do componente (nunca em URL, registro ou armazenamento) e é mantido quando o segundo fator
// venceu. O diálogo NÃO mostra o e-mail: o título cita só o identificador curto. A contagem usa a mesma normalização do servidor.

type Decisao = "aprovar" | "recusar";
const VERBO: Record<Decisao, "Aprovar" | "Recusar"> = { aprovar: "Aprovar", recusar: "Recusar" };
const TITULO: Record<Decisao, string> = {
  aprovar: "Aprovar o cadastro?",
  recusar: "Recusar o cadastro?",
};
const AJUDA_DO_MOTIVO = "O motivo fica registrado. Não escreva o e-mail nem dados da pessoa.";
const MENSAGENS = {
  aprovada: "Feito. Cadastro aprovado. A pessoa verá o aviso de privacidade ao entrar.",
  recusada: "Feito. Cadastro recusado. A pessoa perde o acesso e não recebe novo link.",
  jaDecidido: "Atenção. Este cadastro já foi decidido. Recarregue a fila.",
  inexistente: "Atenção. Este cadastro não existe mais. Recarregue a fila.",
  papel: "Erro. Esta conta não é de Estudante. Nada foi alterado.",
  falha: "Erro. Não foi possível registrar a decisão. Nada foi alterado. Tente de novo.",
} as const;
// A conexão que cai vira o `falha` do servidor, no próprio diálogo, com o motivo no estado do componente (06-47.2).
const decidirSemQueda = semQueda<EstadoDaDecisaoDeCadastro, ResultadoDaDecisaoDeCadastro>(
  decidirCadastro,
  () => ({
    ok: false,
    motivo: "falha",
  }),
);
const MIN = LIMITES.motivoDaDecisaoMin;
const MAXIMO = LIMITES.motivoDaDecisaoMax;
const DE_1000 = new Intl.NumberFormat("pt-BR");

// O aviso do resultado vive FORA da linha: a linha decidida sai da fila e leva o diálogo junto.
type Aviso = { chave: number; texto: string } | null;
let aviso: Aviso = null;
let contador = 0;
const ouvintes = new Set<() => void>();
function definirAviso(texto: string | null) {
  aviso = texto === null ? null : { chave: ++contador, texto };
  for (const o of ouvintes) o();
}
function assinar(o: () => void) {
  ouvintes.add(o);
  return () => {
    ouvintes.delete(o);
  };
}

/** O resultado da decisão, no topo da lista: `role="status"` e o foco no `h2` da região. */
export function AvisoDeDecisaoDeCadastro() {
  const atual = useSyncExternalStore(
    assinar,
    () => aviso,
    () => null,
  );
  const titulo = useRef<HTMLHeadingElement>(null);
  const chave = atual?.chave;
  useEffect(() => {
    if (chave !== undefined) titulo.current?.focus();
  }, [chave]);
  useEffect(() => () => definirAviso(null), []);
  if (!atual) return null;
  return (
    <section
      aria-labelledby="titulo-da-decisao-de-cadastro"
      data-slot="aviso-de-decisao"
      className="flex flex-col gap-2"
    >
      <h2
        id="titulo-da-decisao-de-cadastro"
        ref={titulo}
        tabIndex={-1}
        className="text-label text-ink-muted outline-none"
      >
        Decisão registrada
      </h2>
      <StatusMessage tipo="sucesso">{semPalavraDeAbertura(atual.texto)}</StatusMessage>
    </section>
  );
}

type Props = { conviteId: string; idCurto: string };

export function DecidirCadastroDialogo({ conviteId, idCurto }: Props) {
  const roteador = useRouter();
  // O aviso de sucesso sai AQUI, no retorno da ação: `revalidatePath` já tira a linha decidida da fila, e um efeito do componente
  // desmontado nunca rodaria.
  const [estado, enviar, enviando] = useActionState<EstadoDaDecisaoDeCadastro, FormData>(
    async (anterior, dados) => {
      const r = await decidirSemQueda(anterior, dados);
      if (r.ok) {
        definirAviso(r.decisao === "aprovada" ? MENSAGENS.aprovada : MENSAGENS.recusada);
        focoNoAviso.current = true;
        setDecisao(null);
      }
      return r;
    },
    null,
  );
  const [pronto, setPronto] = useState(false);
  const [decisao, setDecisao] = useState<Decisao | null>(null);
  const [motivo, setMotivo] = useState("");
  const [tocou, setTocou] = useState(false);
  // O resultado já tratado ou descartado: ao reabrir, o erro da tentativa anterior não volta.
  const [tratado, setTratado] = useState<EstadoDaDecisaoDeCadastro>(null);
  const botoes = useRef<Record<Decisao, HTMLButtonElement | null>>({
    aprovar: null,
    recusar: null,
  });
  const ultimo = useRef<Decisao | null>(null);
  const focoNoAviso = useRef(false);
  const aberto = decisao !== null;

  useEffect(() => setPronto(true), []);

  const normal = normalizarTexto(motivo, false);
  const pontos = Array.from(normal.ok ? normal.texto : motivo.normalize("NFC")).length;
  const problema: "vazio" | "longo" | "caractere" | null = !normal.ok
    ? normal.problema
    : pontos < MIN
      ? "vazio"
      : pontos > MAXIMO
        ? "longo"
        : null;
  const invalido = problema !== null;
  const recusa = estado !== null && estado !== tratado && !estado.ok ? estado.motivo : null;
  const erroDoCampo =
    problema === "longo" || problema === "caractere"
      ? mensagemDeCampo("motivo", problema, "decisao")
      : tocou && problema === "vazio"
        ? mensagemDeCampo("motivo", "vazio", "decisao")
        : recusa === "motivo"
          ? mensagemDeCampo("motivo", "vazio", "decisao")
          : null;

  function abrir(d: Decisao) {
    if (!pronto) return;
    setMotivo("");
    setTocou(false);
    setTratado(estado);
    focoNoAviso.current = false;
    ultimo.current = d;
    setDecisao(d);
  }

  function aoMudarAbertura(valor: boolean) {
    if (!valor && !enviando) setDecisao(null);
  }

  return (
    <div className="flex flex-col gap-3 min-[390px]:flex-row" data-slot="acoes-do-cadastro">
      {(["aprovar", "recusar"] as const).map((d) => (
        <Button
          key={d}
          type="button"
          variant="secondary"
          data-slot={`decidir-${d}`}
          disabled={!pronto}
          ref={(el) => {
            botoes.current[d] = el;
          }}
          onClick={() => abrir(d)}
        >
          {VERBO[d]}
        </Button>
      ))}
      <AlertDialog open={aberto} onOpenChange={aoMudarAbertura}>
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] max-w-[32rem] overflow-y-auto"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!focoNoAviso.current && ultimo.current) botoes.current[ultimo.current]?.focus();
          }}
        >
          {decisao ? (
            <form className="grid gap-4" noValidate action={enviar}>
              <input type="hidden" name="id" value={conviteId} />
              <input type="hidden" name="decisao" value={decisao} />
              <AlertDialogHeader>
                <AlertDialogTitle>{TITULO[decisao]}</AlertDialogTitle>
                <AlertDialogDescription className="text-meta text-ink-muted">
                  Cadastro {idCurto}
                </AlertDialogDescription>
              </AlertDialogHeader>

              <Field>
                <FieldLabel htmlFor={`motivo-${idCurto}`}>Motivo da decisão</FieldLabel>
                <FieldDescription id={`ajuda-${idCurto}`}>{AJUDA_DO_MOTIVO}</FieldDescription>
                <Textarea
                  id={`motivo-${idCurto}`}
                  name="motivo"
                  value={motivo}
                  readOnly={enviando}
                  autoComplete="off"
                  aria-invalid={erroDoCampo !== null || undefined}
                  aria-describedby={`ajuda-${idCurto} contador-${idCurto}${erroDoCampo ? ` erro-${idCurto}` : ""}`}
                  onChange={(e) => {
                    setMotivo(e.target.value);
                    setTocou(true);
                    setTratado(estado);
                  }}
                />
                <p id={`contador-${idCurto}`} className="text-meta text-ink-muted" role="status">
                  {DE_1000.format(pontos)} de {DE_1000.format(MAXIMO)} caracteres
                </p>
                {erroDoCampo ? (
                  <p id={`erro-${idCurto}`} className="text-meta text-signal-error">
                    <span className="text-label mr-2">Erro.</span>
                    {erroDoCampo}
                  </p>
                ) : null}
              </Field>

              {recusa !== null && recusa !== "motivo" ? (
                <StatusMessage
                  tipo={recusa === "segundo-fator" || recusa === "falha" ? "erro" : "aviso"}
                  acao={
                    recusa === "segundo-fator" ? (
                      <Button asChild variant="secondary">
                        <a href={rotaDoSegundoFator("/admin/segundo-fator", "/admin/cadastros")}>
                          {MENSAGENS_FICHA.confirmarSegundoFator}
                        </a>
                      </Button>
                    ) : recusa === "falha" || recusa === "papel-invalido" ? undefined : (
                      <Button type="button" variant="secondary" onClick={() => roteador.refresh()}>
                        Recarregar a fila
                      </Button>
                    )
                  }
                >
                  {semPalavraDeAbertura(
                    recusa === "segundo-fator"
                      ? MENSAGENS_FICHA.segundoFatorVencido
                      : recusa === "ja-decidido"
                        ? MENSAGENS.jaDecidido
                        : recusa === "inexistente"
                          ? MENSAGENS.inexistente
                          : recusa === "papel-invalido"
                            ? MENSAGENS.papel
                            : MENSAGENS.falha,
                  )}
                </StatusMessage>
              ) : null}

              <AlertDialogFooter>
                <AlertDialogCancel autoFocus disabled={enviando} className="min-h-11">
                  Cancelar
                </AlertDialogCancel>
                <Button
                  type="submit"
                  variant="primary"
                  className="min-h-11"
                  aria-busy={enviando || undefined}
                  disabled={enviando || invalido}
                >
                  {enviando ? "Decidindo…" : VERBO[decisao]}
                </Button>
              </AlertDialogFooter>
            </form>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
