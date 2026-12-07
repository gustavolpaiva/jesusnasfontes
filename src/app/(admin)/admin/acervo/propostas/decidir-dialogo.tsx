"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ehSinalDeNavegacao } from "@/app/(admin)/admin/convites/mensagens";
import { MarcaProvisoria } from "@/components/assistente/estados-do-assistente";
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
import { MENSAGENS_FICHA } from "@/modules/acervo/painel-fichas";
import { enderecoDoSegundoFator as rotaDoSegundoFator } from "@/modules/identidade/retorno-segundo-fator";
import { semPalavraDeAbertura } from "@/modules/mapa/erros-da-revisao";
import { decidirPropostaAction } from "@/modules/propostas-de-fonte/acoes-admin";
import { LIMITES, lerDecisao } from "@/modules/propostas-de-fonte/campos";
import {
  CRITERIO_DE_ACEITE_PROVISORIO,
  MENSAGENS_DO_ADMIN,
  mensagemDeCampo,
} from "@/modules/propostas-de-fonte/textos";

// O diálogo de decisão da fila de Propostas (PROP-03, PROP-04; AD5-03, AD5-06; UI-SPEC Tela 3). Nenhuma lógica de permissão aqui:
// a guarda é a da ação e a do banco. O que o Admin digitou (o motivo) fica só no estado do componente: nunca vai à URL, a
// registro ou a armazenamento. O título e o autor da Proposta são texto de terceiro e entram só como texto React.

type Decisao = "aprovada" | "recusada";
const VERBO: Record<Decisao, "Aprovar" | "Recusar"> = { aprovada: "Aprovar", recusada: "Recusar" };
const TITULO_DO_DIALOGO: Record<Decisao, string> = {
  aprovada: "Aprovar a Proposta?",
  recusada: "Recusar a Proposta?",
};
const ROTULO_DO_MOTIVO = "Motivo da decisão";
const AJUDA_DO_MOTIVO = "O Estudante vai ler este motivo. Não escreva o seu nome.";
const RECARREGAR_A_FILA = "Recarregar a fila";
const DECIDINDO = "Decidindo…";
const MAXIMO = LIMITES.motivoDaDecisaoMax;
const DE_1000 = new Intl.NumberFormat("pt-BR");

// O aviso do resultado vive FORA da linha: a linha decidida sai da fila e leva o diálogo junto. Um pequeno estado de módulo
// (os dois componentes estão neste mesmo pacote de cliente) o mantém entre a decisão e a atualização da fila.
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

/** O resultado da decisão, no topo da lista: `role="status"` e o foco no `h2` da região (a linha saiu da fila de pendentes). */
export function AvisoDeDecisao() {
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
  // Sai quando a pessoa troca de tela: a mensagem de uma decisão não deve reaparecer depois.
  useEffect(() => () => definirAviso(null), []);
  if (!atual) return null;
  return (
    <section
      aria-labelledby="titulo-da-decisao"
      data-slot="aviso-de-decisao"
      className="flex flex-col gap-2"
    >
      <h2
        id="titulo-da-decisao"
        ref={titulo}
        tabIndex={-1}
        className="text-label text-ink-muted outline-none"
      >
        Decisão registrada
      </h2>
      <StatusMessage tipo="sucesso">{atual.texto}</StatusMessage>
    </section>
  );
}

type Recusa =
  | { tipo: "segundo-fator"; mensagem: string }
  | { tipo: "ja-decidida" | "inexistente"; mensagem: string }
  | { tipo: "falha"; mensagem: string }
  | { tipo: "campo"; mensagem: string };

type Props = { propostaId: string; titulo: string; autor: string };

export function DecidirDialogo({ propostaId, titulo, autor }: Props) {
  const roteador = useRouter();
  const [pronto, setPronto] = useState(false);
  const [decisao, setDecisao] = useState<Decisao | null>(null);
  const [motivo, setMotivo] = useState("");
  const [tocou, setTocou] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [recusa, setRecusa] = useState<Recusa | null>(null);
  const botoes = useRef<Record<Decisao, HTMLButtonElement | null>>({
    aprovada: null,
    recusada: null,
  });
  const ultimo = useRef<Decisao | null>(null);
  const aberto = decisao !== null;
  // Fechou porque a decisão valeu: o foco vai ao `h2` do aviso, não ao botão da linha que está saindo.
  const focoNoAviso = useRef(false);

  useEffect(() => setPronto(true), []);

  // A validade e a contagem são do SERVIDOR: `lerDecisao` (a mesma função que a ação usa) normaliza (NFC, espaços, quebras) e conta em
  // PONTOS DE CÓDIGO, não em unidades UTF-16. A tela não reescreve essa regra nem corta o que foi digitado: só lê o veredito.
  const lido = lerDecisao({ propostaId, decisao: decisao ?? "aprovada", motivo });
  const problema = lido.ok ? null : lido.campo === "motivo" ? lido.problema : "forma";
  const curto = problema === "vazio";
  const invalido = problema !== null;
  // Aceito: os pontos do texto JÁ normalizado, o que o servidor contou. Recusado: a normalização de composição (NFC) que `lerDecisao`
  // aplica antes de contar (letra + acento solto vira uma letra só); o colapso de espaços e quebras não é exposto pelo módulo.
  const pontos = Array.from(lido.ok ? lido.valor.motivo : motivo.normalize("NFC")).length;
  const erroDoCampo =
    problema === "longo" || problema === "caractere"
      ? mensagemDeCampo("motivo", problema, "decisao")
      : tocou && curto
        ? mensagemDeCampo("motivo", "vazio", "decisao")
        : recusa?.tipo === "campo"
          ? recusa.mensagem
          : null;

  function abrir(d: Decisao) {
    if (!pronto) return;
    setMotivo("");
    setTocou(false);
    setRecusa(null);
    focoNoAviso.current = false;
    ultimo.current = d;
    setDecisao(d);
  }

  function aoMudarAbertura(valor: boolean) {
    // Durante o envio o diálogo não fecha por Esc nem por clique fora.
    if (!valor && !enviando) setDecisao(null);
  }

  async function confirmar() {
    if (decisao === null || enviando || invalido) return;
    setEnviando(true);
    setRecusa(null);
    try {
      const r = await decidirPropostaAction({ propostaId, decisao, motivo });
      if (r.ok) {
        definirAviso(
          semPalavraDeAbertura(
            decisao === "aprovada" ? MENSAGENS_DO_ADMIN.tarefaCriada : MENSAGENS_DO_ADMIN.recusada,
          ),
        );
        focoNoAviso.current = true;
        setDecisao(null);
        roteador.refresh();
        return;
      }
      if (r.motivo === "segundo-fator") {
        setRecusa({ tipo: "segundo-fator", mensagem: MENSAGENS_DO_ADMIN.segundoFatorVencido });
      } else if (r.motivo === "ja-decidida") {
        setRecusa({ tipo: "ja-decidida", mensagem: MENSAGENS_DO_ADMIN.jaDecidida });
      } else if (r.motivo === "inexistente") {
        setRecusa({ tipo: "inexistente", mensagem: MENSAGENS_DO_ADMIN.inexistente });
      } else if (r.motivo === "invalida") {
        setRecusa({ tipo: "campo", mensagem: mensagemDeCampo("motivo", "vazio", "decisao") });
      } else {
        setRecusa({ tipo: "falha", mensagem: MENSAGENS_DO_ADMIN.falha });
      }
    } catch (erro) {
      if (ehSinalDeNavegacao(erro)) throw erro;
      setRecusa({ tipo: "falha", mensagem: MENSAGENS_DO_ADMIN.falha });
    } finally {
      setEnviando(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 min-[390px]:flex-row" data-slot="acoes-da-proposta">
      {(["aprovada", "recusada"] as const).map((d) => (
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
            // O Radix devolveria o foco ao gatilho que ele conhece; como os botões são nossos, o foco volta ao que abriu
            // (ou ao `h2` do aviso quando a decisão valeu).
            e.preventDefault();
            if (!focoNoAviso.current && ultimo.current) botoes.current[ultimo.current]?.focus();
          }}
        >
          {decisao ? (
            <form
              className="grid gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void confirmar();
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>{TITULO_DO_DIALOGO[decisao]}</AlertDialogTitle>
                <AlertDialogDescription className="text-meta text-ink-muted [overflow-wrap:anywhere]">
                  {titulo}, de {autor}
                </AlertDialogDescription>
              </AlertDialogHeader>

              <div className="flex flex-col gap-2" data-slot="criterio-de-aceite">
                <MarcaProvisoria />
                <p className="text-meta [overflow-wrap:anywhere]">
                  {CRITERIO_DE_ACEITE_PROVISORIO}
                </p>
              </div>

              <Field>
                <FieldLabel htmlFor={`motivo-${propostaId}`}>{ROTULO_DO_MOTIVO}</FieldLabel>
                <FieldDescription id={`ajuda-${propostaId}`}>{AJUDA_DO_MOTIVO}</FieldDescription>
                <Textarea
                  id={`motivo-${propostaId}`}
                  name="motivo"
                  value={motivo}
                  disabled={enviando}
                  aria-invalid={erroDoCampo !== null || undefined}
                  aria-describedby={`ajuda-${propostaId} contador-${propostaId}${erroDoCampo ? ` erro-${propostaId}` : ""}`}
                  onChange={(e) => {
                    setMotivo(e.target.value);
                    setTocou(true);
                    if (recusa?.tipo === "campo") setRecusa(null);
                  }}
                />
                <p id={`contador-${propostaId}`} className="text-meta text-ink-muted" role="status">
                  {DE_1000.format(pontos)} de {DE_1000.format(MAXIMO)} caracteres
                </p>
                {erroDoCampo ? (
                  <p id={`erro-${propostaId}`} className="text-meta text-signal-error">
                    <span className="text-label mr-2">Erro.</span>
                    {erroDoCampo}
                  </p>
                ) : null}
              </Field>

              {recusa && recusa.tipo !== "campo" ? (
                <StatusMessage
                  tipo={
                    recusa.tipo === "segundo-fator" || recusa.tipo === "falha" ? "erro" : "aviso"
                  }
                  acao={
                    recusa.tipo === "segundo-fator" ? (
                      <Button asChild variant="secondary">
                        <a
                          href={rotaDoSegundoFator(
                            "/admin/segundo-fator",
                            "/admin/acervo/propostas",
                          )}
                        >
                          {MENSAGENS_FICHA.confirmarSegundoFator}
                        </a>
                      </Button>
                    ) : recusa.tipo === "falha" ? undefined : (
                      <Button type="button" variant="secondary" onClick={() => roteador.refresh()}>
                        {RECARREGAR_A_FILA}
                      </Button>
                    )
                  }
                >
                  {semPalavraDeAbertura(recusa.mensagem)}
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
                  {enviando ? DECIDINDO : VERBO[decisao]}
                </Button>
              </AlertDialogFooter>
            </form>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
