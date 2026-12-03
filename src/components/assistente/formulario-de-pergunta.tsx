"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { PainelDoMapaDoAssistente } from "@/components/assistente/painel-do-mapa-do-assistente";
import {
  PerguntaEcoada,
  RespostaDoAssistente,
} from "@/components/assistente/resposta-do-assistente";
import { StatusMessage } from "@/components/estado/status-message";
import { Algarismos } from "@/components/ui/algarismos";
import { Button } from "@/components/ui/button";
import { Field, FieldError } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import {
  perguntarAoAssistente,
  type ResultadoDaPergunta,
} from "@/modules/assistente/acao-perguntar";
import type { RespostaDoAssistente as Resposta } from "@/modules/assistente/contrato";

// A pergunta e a resposta do Assistente (plano 04-13b, TRACER 3 de 3; UI-SPEC "Tela 1"; ASST-01, ASST-02, ASST-03, ASST-05; T-04-29).
//
// A pergunta chega ao servidor por POST (a Server Action `perguntarAoAssistente`, pelo `useActionState`) e NUNCA está na URL: ela vive só na
// memória deste componente. Não vai a `localStorage`, `sessionStorage`, cookie, `console` nem atributo de dado. Durante a espera a resposta
// anterior sai da tela; a resposta nova só aparece INTEIRA, depois de validada pelo servidor (sem streaming: texto do modelo antes da
// validação violaria o ASST-03). O campo é controlado: o React o reinicia só quando é não controlado, então o texto digitado sobrevive a
// um erro. Uma resposta aceita ou recusada limpa o campo; erro de rede, ocupado, indisponível e cota o mantêm.
//
// O botão só vale depois de a página hidratar (enviado antes, o formulário faria um POST nativo que ninguém trata).

type Retorno = ResultadoDaPergunta | { ok: false; erro: "offline" };
type Estado = { pergunta: string; retorno: Retorno } | null;

/** Estados em que a pergunta já foi tratada e o campo se limpa; nos demais (ocupado, indisponível, cota) o texto fica para tentar de novo. */
const LIMPAM_O_CAMPO = new Set<Resposta["estado"]>([
  "resposta",
  "sem_fonte",
  "pessoal",
  "crise",
  "consentimento",
  "desligado",
]);
/** Sem formulário: com o Assistente desligado ou sem o aceite do aviso não há o que perguntar. */
const SEM_FORMULARIO = new Set<Resposta["estado"]>(["consentimento", "desligado"]);

const PRAZO_DA_ESPERA_LONGA_MS = 10_000;

async function executar(_anterior: Estado, dados: FormData): Promise<Estado> {
  const pergunta = String(dados.get("pergunta") ?? "");
  try {
    return { pergunta, retorno: await perguntarAoAssistente(null, dados) };
  } catch {
    // A chamada nem chegou ao servidor, ou ele caiu: nada do erro é lido (pode carregar a pergunta).
    const sem = typeof navigator !== "undefined" && !navigator.onLine;
    return { pergunta, retorno: { ok: false, erro: sem ? "offline" : "falha" } };
  }
}

function EsperaDaResposta({ demorou }: { demorou: boolean }) {
  return (
    <div role="status" data-slot="espera-da-resposta" className="flex flex-col gap-4">
      <p className="text-ui">
        {demorou ? "Ainda procurando. Pode levar até meio minuto." : "Procurando nas Fontes…"}
      </p>
      {/* A altura de uma resposta de três afirmações: a página não salta quando ela chega. */}
      <div aria-hidden="true" className="flex flex-col gap-6">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex flex-col gap-2">
            <Skeleton className="h-6 w-full" />
            <Skeleton className="h-6 w-4/5" />
          </div>
        ))}
      </div>
    </div>
  );
}

export function FormularioDePergunta({ limite }: { limite: number }) {
  const [estado, enviar, pendente] = useActionState(executar, null);
  const [campo, setCampo] = useState("");
  const [vazio, setVazio] = useState(false);
  const [pronto, setPronto] = useState(false);
  const [demorou, setDemorou] = useState(false);
  const campoRef = useRef<HTMLTextAreaElement>(null);
  const formulario = useRef<HTMLFormElement>(null);
  useEffect(() => setPronto(true), []);

  // A espera longa: passados 10 s a frase muda (o prazo de corte é do servidor).
  useEffect(() => {
    setDemorou(false);
    if (!pendente) return;
    const t = setTimeout(() => setDemorou(true), PRAZO_DA_ESPERA_LONGA_MS);
    return () => clearTimeout(t);
  }, [pendente]);

  // Pergunta tratada: o campo se limpa (e `crise` não a ecoa em lugar algum).
  useEffect(() => {
    if (estado?.retorno.ok && LIMPAM_O_CAMPO.has(estado.retorno.resposta.estado)) setCampo("");
  }, [estado]);

  const retorno = pendente ? null : (estado?.retorno ?? null);
  const resposta: Resposta | null = retorno?.ok ? retorno.resposta : null;
  const primeiraCitacao =
    resposta?.estado === "resposta" ? resposta.afirmacoes[0]?.citacoes[0] : undefined;
  const semFormulario = resposta !== null && SEM_FORMULARIO.has(resposta.estado);
  const perguntaInvalida = retorno !== null && !retorno.ok && retorno.erro === "pergunta-invalida";
  const campoComErro = vazio || perguntaInvalida;
  const n = campo.length;
  const avisoDoLimite =
    n >= limite
      ? "Limite de caracteres atingido."
      : n >= Math.ceil(limite * 0.9)
        ? `Faltam ${limite - n} caracteres.`
        : "";

  function aoEnviar(dados: FormData) {
    if (!pronto || pendente) return;
    if (campo.trim() === "") {
      setVazio(true);
      campoRef.current?.focus();
      return;
    }
    setVazio(false);
    enviar(dados);
  }

  const colunaDeLeitura = "flex min-w-0 max-w-[calc(25.5*var(--text-leitura))] flex-col gap-8";
  return (
    <div className="flex flex-col gap-8">
      <div className={colunaDeLeitura}>
        {semFormulario ? null : (
          <form ref={formulario} action={aoEnviar} className="flex flex-col gap-4">
            <Field>
              <Label htmlFor="pergunta-do-assistente">Sua pergunta</Label>
              <Textarea
                ref={campoRef}
                id="pergunta-do-assistente"
                name="pergunta"
                value={campo}
                onChange={(e) => {
                  setCampo(e.target.value);
                  if (vazio) setVazio(false);
                }}
                readOnly={pendente}
                rows={4}
                maxLength={limite}
                autoComplete="off"
                spellCheck
                className="min-h-32"
                aria-invalid={campoComErro || undefined}
                aria-describedby={
                  campoComErro
                    ? "ajuda-da-pergunta contagem-da-pergunta erro-da-pergunta"
                    : "ajuda-da-pergunta contagem-da-pergunta"
                }
              />
              <p id="ajuda-da-pergunta" className="text-meta text-ink-muted">
                O Admin pode ler suas perguntas e as respostas. Não escreva o nome nem dado de
                outras pessoas.
              </p>
              <p id="contagem-da-pergunta" className="text-meta text-ink-muted">
                <Algarismos>{`${n} de ${limite} caracteres`}</Algarismos>
              </p>
              {/* Só ao chegar a 90% e a 100% o leitor de tela é avisado; a cada tecla, não. */}
              <p role="status" className="sr-only">
                {avisoDoLimite}
              </p>
              {campoComErro ? (
                <div id="erro-da-pergunta">
                  <FieldError>
                    {vazio
                      ? "Escreva uma pergunta."
                      : `Escreva uma pergunta de até ${limite} caracteres.`}
                  </FieldError>
                </div>
              ) : null}
            </Field>
            <Button
              type="submit"
              variant="primary"
              className="w-full sm:w-fit"
              disabled={!pronto}
              aria-disabled={pendente || undefined}
              aria-busy={pendente}
            >
              {pendente ? "Perguntando…" : "Perguntar"}
            </Button>
          </form>
        )}

        {pendente ? <EsperaDaResposta demorou={demorou} /> : null}

        {retorno !== null && !retorno.ok && retorno.erro !== "pergunta-invalida" ? (
          <StatusMessage
            tipo="erro"
            acao={
              <Button
                type="button"
                variant="secondary"
                onClick={() => formulario.current?.requestSubmit()}
              >
                Tentar de novo
              </Button>
            }
          >
            {retorno.erro === "offline"
              ? "Sem conexão. O Assistente precisa de internet."
              : "Não conseguimos responder agora. Tente de novo."}
          </StatusMessage>
        ) : null}

        {primeiraCitacao && estado !== null ? <PerguntaEcoada pergunta={estado.pergunta} /> : null}
      </div>

      {resposta !== null ? (
        <div
          className={
            primeiraCitacao
              ? "grid gap-8 lg:grid-cols-[minmax(0,1fr)_24rem] lg:items-start"
              : "flex flex-col gap-8"
          }
        >
          <div className={colunaDeLeitura}>
            <RespostaDoAssistente resposta={resposta} />
          </div>
          {primeiraCitacao ? (
            <PainelDoMapaDoAssistente
              fonteSlug={primeiraCitacao.fonteSlug}
              fonteTitulo={primeiraCitacao.fonteTitulo}
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
