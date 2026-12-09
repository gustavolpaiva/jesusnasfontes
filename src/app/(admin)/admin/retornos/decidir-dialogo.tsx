"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ehSinalDeNavegacao } from "@/app/(admin)/admin/convites/mensagens";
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
import { decidirRetornoAcao } from "@/modules/retornos/acoes-admin";
import {
  type Alvo,
  LIMITES,
  lerDecisaoDeRetorno,
  normalizarTexto,
  type Tipo,
} from "@/modules/retornos/campos";
import {
  MENSAGENS_DO_ADMIN,
  mensagemDeCampo,
  ROTULO_DO_ALVO,
  ROTULO_DO_TIPO,
} from "@/modules/retornos/textos";

// O diálogo de decisão da fila de Retornos (RET-05; AD6-03, AD6-35; UI-SPEC Tela 3). Nenhuma lógica de permissão aqui: a guarda é a da
// ação e a do banco. O motivo digitado fica só no estado do componente: nunca vai à URL, a registro ou a armazenamento. O contador
// e a validação usam as funções do módulo (`normalizarTexto`, `lerDecisaoDeRetorno`): medem como o banco mede. Não importa nada do módulo de IA.

type Decisao = "acatado" | "recusado";
const VERBO: Record<Decisao, "Acatar" | "Recusar"> = { acatado: "Acatar", recusado: "Recusar" };
const TITULO_DO_DIALOGO: Record<Decisao, string> = {
  acatado: "Acatar o retorno?",
  recusado: "Recusar o retorno?",
};
const ROTULO_DO_MOTIVO = "Motivo da decisão";
const AJUDA_DO_MOTIVO = "O Estudante vai ler este motivo. Não escreva o seu nome.";
const RECARREGAR_A_FILA = "Recarregar a fila";
const DECIDINDO = "Decidindo…";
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
export function AvisoDeDecisaoDeRetorno() {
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
      aria-labelledby="titulo-da-decisao-de-retorno"
      data-slot="aviso-de-decisao"
      className="flex flex-col gap-2"
    >
      <h2
        id="titulo-da-decisao-de-retorno"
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
  | { tipo: "segundo-fator" | "ja-decidido" | "inexistente" | "falha"; mensagem: string }
  | { tipo: "campo"; mensagem: string };

type Props = { retornoId: string; tipo: Tipo; alvo: Alvo };

export function DecidirRetornoDialogo({ retornoId, tipo, alvo }: Props) {
  const roteador = useRouter();
  const [pronto, setPronto] = useState(false);
  const [decisao, setDecisao] = useState<Decisao | null>(null);
  const [motivo, setMotivo] = useState("");
  const [tocou, setTocou] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [recusa, setRecusa] = useState<Recusa | null>(null);
  const botoes = useRef<Record<Decisao, HTMLButtonElement | null>>({
    acatado: null,
    recusado: null,
  });
  const ultimo = useRef<Decisao | null>(null);
  const aberto = decisao !== null;
  const focoNoAviso = useRef(false);

  useEffect(() => setPronto(true), []);

  // Validade e contagem são do módulo (as mesmas funções da ação): contagem em pontos de código DEPOIS do colapso de espaços.
  const lido = lerDecisaoDeRetorno({ decisao: decisao ?? "acatado", motivo });
  const problema = lido.ok ? null : lido.campo === "motivo" ? lido.problema : "forma";
  const invalido = problema !== null;
  const normal = normalizarTexto(motivo, false);
  const pontos = Array.from(normal.ok ? normal.texto : motivo.normalize("NFC")).length;
  const erroDoCampo =
    problema === "longo" || problema === "caractere"
      ? mensagemDeCampo("motivo", problema, "decisao")
      : tocou && problema === "vazio"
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
    if (!valor && !enviando) setDecisao(null);
  }

  async function confirmar() {
    if (decisao === null || enviando || invalido) return;
    setEnviando(true);
    setRecusa(null);
    try {
      const r = await decidirRetornoAcao(retornoId, { decisao, motivo });
      if (r.ok) {
        definirAviso(
          semPalavraDeAbertura(
            r.decisao === "acatado" ? MENSAGENS_DO_ADMIN.acatado : MENSAGENS_DO_ADMIN.recusado,
          ),
        );
        focoNoAviso.current = true;
        setDecisao(null);
        roteador.refresh();
        return;
      }
      if (r.motivo === "segundo-fator") {
        setRecusa({ tipo: "segundo-fator", mensagem: MENSAGENS_DO_ADMIN.segundoFatorVencido });
      } else if (r.motivo === "ja-decidido") {
        setRecusa({ tipo: "ja-decidido", mensagem: MENSAGENS_DO_ADMIN.jaDecidido });
      } else if (r.motivo === "inexistente") {
        setRecusa({ tipo: "inexistente", mensagem: MENSAGENS_DO_ADMIN.inexistente });
      } else if (r.motivo === "invalido") {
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
    <div className="flex flex-col gap-3 min-[390px]:flex-row" data-slot="acoes-do-retorno">
      {(["acatado", "recusado"] as const).map((d) => (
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
                <AlertDialogDescription className="text-meta text-ink-muted">
                  {ROTULO_DO_TIPO[tipo]} · {ROTULO_DO_ALVO[alvo]}
                </AlertDialogDescription>
              </AlertDialogHeader>

              <Field>
                <FieldLabel htmlFor={`motivo-${retornoId}`}>{ROTULO_DO_MOTIVO}</FieldLabel>
                <FieldDescription id={`ajuda-${retornoId}`}>{AJUDA_DO_MOTIVO}</FieldDescription>
                <Textarea
                  id={`motivo-${retornoId}`}
                  name="motivo"
                  value={motivo}
                  disabled={enviando}
                  aria-invalid={erroDoCampo !== null || undefined}
                  aria-describedby={`ajuda-${retornoId} contador-${retornoId}${erroDoCampo ? ` erro-${retornoId}` : ""}`}
                  onChange={(e) => {
                    setMotivo(e.target.value);
                    setTocou(true);
                    if (recusa?.tipo === "campo") setRecusa(null);
                  }}
                />
                <p id={`contador-${retornoId}`} className="text-meta text-ink-muted" role="status">
                  {DE_1000.format(pontos)} de {DE_1000.format(MAXIMO)} caracteres
                </p>
                {erroDoCampo ? (
                  <p id={`erro-${retornoId}`} className="text-meta text-signal-error">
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
                        <a href={rotaDoSegundoFator("/admin/segundo-fator", "/admin/retornos")}>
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
