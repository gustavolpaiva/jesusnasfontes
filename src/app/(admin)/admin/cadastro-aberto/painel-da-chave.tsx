"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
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
import { Input } from "@/components/ui/input";
import { MENSAGENS_FICHA } from "@/modules/acervo/painel-fichas";
import { alterarChave } from "@/modules/identidade/cadastro-aberto/acoes-chave";
import {
  MAX_REFERENCIA,
  MIN_REFERENCIA,
  tamanhoDaReferencia,
} from "@/modules/identidade/cadastro-aberto/referencia";
import { enderecoDoSegundoFator as rotaDoSegundoFator } from "@/modules/identidade/retorno-segundo-fator";
import { semPalavraDeAbertura } from "@/modules/mapa/erros-da-revisao";

// O painel das chaves do cadastro aberto (ABRE-02, ABRE-03; AD6-10, AD6-25; UI-SPEC Tela 6). Nenhuma lógica de permissão aqui: a guarda é
// a da ação e a do banco. A tela NÃO tem botão que libere o texto jurídico (isso é do dono, fora da aplicação) e nunca liga a chave
// sozinha: só o clique do Admin, com a referência da ordem. A referência digitada fica só no estado do componente (nunca em URL,
// armazenamento nem registro) e é mantida quando o segundo fator venceu.

const MIN = MIN_REFERENCIA;
const MAX = MAX_REFERENCIA;
const RAZAO_JURIDICA =
  "Para ligar, o texto jurídico precisa estar liberado. Isso é feito pelo dono, fora desta tela.";
const ROTULO_DA_REFERENCIA = "Referência da ordem escrita do dono";
const AJUDA_DA_REFERENCIA = "Cite o identificador da ordem (data e assunto), não o conteúdo dela.";
const ERRO_CURTO = "Escreva a referência da ordem, com pelo menos 3 caracteres.";
const ERRO_LONGO = "Use no máximo 200 caracteres.";
const MENSAGENS = {
  ligado: "Cadastro aberto ligado.",
  desligado: "Cadastro aberto desligado.",
  juridico: "O texto jurídico ainda não foi liberado pelo dono. A chave continua fechada.",
  falha: "Não foi possível mudar a chave. Nada foi alterado. Tente de novo.",
} as const;
const ENVIANDO = "Mudando…";

type Qual = "ligar" | "desligar";
type Recusa = { tipo: "segundo-fator" | "juridico" | "falha" | "campo"; mensagem: string };

type Props = { aberto: boolean; textoJuridicoLiberado: boolean };

export function PainelDaChave({ aberto, textoJuridicoLiberado }: Props) {
  const roteador = useRouter();
  const [pronto, setPronto] = useState(false);
  const [qual, setQual] = useState<Qual | null>(null);
  const [referencia, setReferencia] = useState("");
  const [tocou, setTocou] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [recusa, setRecusa] = useState<Recusa | null>(null);
  const [resultado, setResultado] = useState<string | null>(null);
  const botoes = useRef<Record<Qual, HTMLButtonElement | null>>({ ligar: null, desligar: null });
  const ultimo = useRef<Qual | null>(null);
  const focoNoResultado = useRef(false);
  const aviso = useRef<HTMLParagraphElement>(null);

  useEffect(() => setPronto(true), []);
  useEffect(() => {
    if (resultado !== null && focoNoResultado.current) aviso.current?.focus();
  }, [resultado]);

  // Contagem em pontos de código depois da NFC e de aparar as pontas, como o banco e a ação medem.
  const pontos = tamanhoDaReferencia(referencia);
  const problema = pontos < MIN ? "curto" : pontos > MAX ? "longo" : null;
  const erroDoCampo =
    problema === "longo"
      ? ERRO_LONGO
      : tocou && problema === "curto"
        ? ERRO_CURTO
        : recusa?.tipo === "campo"
          ? recusa.mensagem
          : null;
  const invalido = qual === "ligar" && problema !== null;

  function abrir(q: Qual) {
    if (!pronto) return;
    setReferencia("");
    setTocou(false);
    setRecusa(null);
    focoNoResultado.current = false;
    ultimo.current = q;
    setQual(q);
  }

  function aoMudarAbertura(valor: boolean) {
    if (!valor && !enviando) setQual(null);
  }

  async function confirmar() {
    if (qual === null || enviando || invalido) return;
    setEnviando(true);
    setRecusa(null);
    try {
      const r = await alterarChave({
        aberto: qual === "ligar",
        referencia: qual === "ligar" ? referencia : null,
      });
      if (r.ok) {
        setResultado(r.aberto ? MENSAGENS.ligado : MENSAGENS.desligado);
        focoNoResultado.current = true;
        setQual(null);
        roteador.refresh();
        return;
      }
      if (r.motivo === "segundo-fator") {
        setRecusa({ tipo: "segundo-fator", mensagem: MENSAGENS_FICHA.segundoFatorVencido });
      } else if (r.motivo === "texto-juridico") {
        setRecusa({ tipo: "juridico", mensagem: MENSAGENS.juridico });
      } else if (r.motivo === "referencia") {
        setRecusa({ tipo: "campo", mensagem: ERRO_CURTO });
      } else {
        setRecusa({ tipo: "falha", mensagem: MENSAGENS.falha });
      }
    } catch (erro) {
      if (ehSinalDeNavegacao(erro)) throw erro;
      setRecusa({ tipo: "falha", mensagem: MENSAGENS.falha });
    } finally {
      setEnviando(false);
    }
  }

  const ligarBloqueado = !textoJuridicoLiberado;
  return (
    <div className="flex flex-col gap-4" data-slot="acoes-da-chave">
      <div className="flex flex-col gap-3 min-[390px]:flex-row">
        {aberto ? null : (
          <Button
            type="button"
            variant="primary"
            data-slot="ligar-chave"
            disabled={!pronto}
            aria-disabled={ligarBloqueado || undefined}
            aria-describedby={ligarBloqueado ? "razao-do-ligar" : undefined}
            ref={(el) => {
              botoes.current.ligar = el;
            }}
            // `aria-disabled` (UI-SPEC) mantém o botão no foco, com a razão lida. O clique confere o atributo NO ELEMENTO: quem o
            // tira no navegador chega ao diálogo, e a recusa jurídica é da ação e do banco (AD6-10), nunca só desta tela.
            onClick={(e) => {
              if (e.currentTarget.getAttribute("aria-disabled") === "true") return;
              abrir("ligar");
            }}
          >
            Ligar
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          data-slot="desligar-chave"
          disabled={!pronto}
          ref={(el) => {
            botoes.current.desligar = el;
          }}
          onClick={() => abrir("desligar")}
        >
          Desligar
        </Button>
      </div>
      {ligarBloqueado && !aberto ? (
        <p id="razao-do-ligar" className="text-meta text-ink-muted">
          {RAZAO_JURIDICA}
        </p>
      ) : null}
      {resultado ? (
        <div data-slot="resultado-da-chave">
          <p ref={aviso} tabIndex={-1} className="sr-only outline-none">
            Resultado
          </p>
          <StatusMessage tipo="sucesso">{resultado}</StatusMessage>
        </div>
      ) : null}

      <AlertDialog open={qual !== null} onOpenChange={aoMudarAbertura}>
        <AlertDialogContent
          className="max-h-[calc(100dvh-2rem)] max-w-[32rem] overflow-y-auto"
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            if (!focoNoResultado.current && ultimo.current) botoes.current[ultimo.current]?.focus();
          }}
        >
          {qual ? (
            <form
              className="grid gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                void confirmar();
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {qual === "ligar" ? "Ligar o cadastro aberto?" : "Desligar o cadastro aberto?"}
                </AlertDialogTitle>
                <AlertDialogDescription className="text-meta text-ink-muted">
                  {qual === "ligar"
                    ? "Qualquer pessoa poderá pedir uma conta. Toda conta nova fica em análise até um Admin aprovar."
                    : `O endereço de cadastro deixa de existir para o público. Contas já em análise continuam esperando.${
                        aberto ? "" : " O cadastro já está fechado."
                      }`}
                </AlertDialogDescription>
              </AlertDialogHeader>

              {qual === "ligar" ? (
                <Field>
                  <FieldLabel htmlFor="referencia-da-ordem">{ROTULO_DA_REFERENCIA}</FieldLabel>
                  <FieldDescription id="ajuda-da-referencia">
                    {AJUDA_DA_REFERENCIA}
                  </FieldDescription>
                  <Input
                    id="referencia-da-ordem"
                    name="referencia"
                    type="text"
                    autoComplete="off"
                    value={referencia}
                    disabled={enviando}
                    aria-invalid={erroDoCampo !== null || undefined}
                    aria-describedby={`ajuda-da-referencia contador-da-referencia${erroDoCampo ? " erro-da-referencia" : ""}`}
                    onChange={(e) => {
                      setReferencia(e.target.value);
                      setTocou(true);
                      if (recusa?.tipo === "campo") setRecusa(null);
                    }}
                  />
                  <p id="contador-da-referencia" className="text-meta text-ink-muted" role="status">
                    {pontos} de {MAX} caracteres
                  </p>
                  {erroDoCampo ? (
                    <p id="erro-da-referencia" className="text-meta text-signal-error">
                      <span className="text-label mr-2">Erro.</span>
                      {erroDoCampo}
                    </p>
                  ) : null}
                </Field>
              ) : null}

              {recusa && recusa.tipo !== "campo" ? (
                <StatusMessage
                  tipo={recusa.tipo === "juridico" ? "aviso" : "erro"}
                  acao={
                    recusa.tipo === "segundo-fator" ? (
                      <Button asChild variant="secondary">
                        <a
                          href={rotaDoSegundoFator(
                            "/admin/segundo-fator",
                            "/admin/cadastro-aberto",
                          )}
                        >
                          {MENSAGENS_FICHA.confirmarSegundoFator}
                        </a>
                      </Button>
                    ) : undefined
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
                  variant={qual === "ligar" ? "primary" : "secondary"}
                  className="min-h-11"
                  aria-busy={enviando || undefined}
                  disabled={enviando || invalido}
                >
                  {enviando ? ENVIANDO : qual === "ligar" ? "Ligar" : "Desligar"}
                </Button>
              </AlertDialogFooter>
            </form>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
