"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import { CamposDeHumano, useFichaDeTempo } from "@/components/formulario/campos-de-humano";
import { LimiteDeQueda, type Queda, valorDe } from "@/components/formulario/limite-de-queda";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RECUSA_DE_HUMANO } from "@/lib/humano-comum";
import { type EstadoDoCadastro, pedirCadastro } from "@/modules/identidade/cadastro-aberto/acoes";

const INICIAL: EstadoDoCadastro = { etapa: "email", emailDigitado: "" };

const ERROS = {
  vazio: "Digite o seu e-mail.",
  malformado: "Esse e-mail parece incompleto. Confira e tente de novo.",
  falha: "Não conseguimos enviar agora. Confira sua conexão e tente de novo.",
  humano: RECUSA_DE_HUMANO,
} as const;

// Espelho de `/entrar` (UI-SPEC, Tela 4). `action=` com `useActionState`: o formulário reinicia depois da resposta, e o e-mail digitado
// volta pelo `defaultValue` do estado (só nos erros). Depois do envio a tela não repete o e-mail e é a MESMA para todo caso.
// Os textos chegam prontos da página: `textos.ts` puxa `campos.ts` (banco) e não pode entrar no pacote do navegador.
// A conexão que cai (06-51) remonta o formulário com o e-mail digitado e o mesmo erro `falha` do servidor; a ação do `<form>` segue sendo a
// própria Server Action, para o envio antes da hidratação continuar valendo.
export function FormularioCadastro({
  texto,
  mensagem,
  ficha,
}: {
  texto: string;
  mensagem: string;
  /** A ficha de tempo da verificação de humano, emitida pela página (servidor). */
  ficha: string;
}) {
  return (
    <LimiteDeQueda>
      {(queda) => <Passos queda={queda} texto={texto} mensagem={mensagem} ficha={ficha} />}
    </LimiteDeQueda>
  );
}

function Passos({
  queda,
  texto,
  mensagem,
  ficha,
}: {
  queda: Queda | null;
  texto: string;
  mensagem: string;
  ficha: string;
}) {
  const [estado, acao, pendente] = useActionState(
    pedirCadastro,
    queda
      ? ({
          etapa: "email",
          emailDigitado: valorDe(queda, "email", "email").trim(),
          erro: "falha",
        } as EstadoDoCadastro)
      : INICIAL,
  );
  const fichaEmVigor = useFichaDeTempo(
    ficha,
    estado.etapa === "email" ? estado.fichaNova : undefined,
  );
  const titulo = useRef<HTMLHeadingElement>(null);
  const enviado = estado.etapa === "enviado";
  useEffect(() => {
    if (enviado) titulo.current?.focus();
  }, [enviado]);

  if (estado.etapa === "enviado") {
    return (
      <div className="flex flex-col gap-6">
        <h1 ref={titulo} tabIndex={-1} className="text-display outline-none">
          Verifique seu e-mail
        </h1>
        <p role="status" className="text-leitura">
          {mensagem}
        </p>
        <p className="text-meta text-ink-muted">
          Não chegou? Olhe a caixa de spam e a de promoções.
        </p>
      </div>
    );
  }

  const erro = estado.erro ? ERROS[estado.erro] : null;
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <p className="text-label text-rubric">Cadastro</p>
        <h1 className="text-display">Criar uma conta</h1>
      </div>
      <p className="text-leitura">{texto}</p>
      <form action={acao} data-queda="email" noValidate className="flex flex-col gap-6">
        <Field>
          <FieldLabel htmlFor="email">E-mail</FieldLabel>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            defaultValue={estado.emailDigitado}
            aria-invalid={erro ? true : undefined}
            aria-describedby={erro ? "erro-email" : undefined}
          />
        </Field>
        <CamposDeHumano escopo="cadastro" ficha={fichaEmVigor} />
        {erro ? (
          <div id="erro-email">
            <StatusMessage tipo="erro">{erro}</StatusMessage>
          </div>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          className="w-full"
          pendente={pendente}
          rotuloPendente="Enviando…"
        >
          Receber o link
        </Button>
      </form>
      <p className="text-meta text-ink-muted">
        Já tem conta?{" "}
        <Link href="/entrar" className="inline-flex min-h-11 min-w-11 items-center underline">
          Entrar
        </Link>
      </p>
    </div>
  );
}
