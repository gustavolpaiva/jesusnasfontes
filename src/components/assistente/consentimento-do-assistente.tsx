"use client";

import { ArrowLeft, ChevronDown } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { MarcaProvisoria } from "@/components/assistente/estados-do-assistente";
import { StatusMessage } from "@/components/estado/status-message";
import { Algarismos } from "@/components/ui/algarismos";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { aceitarConsentimentoDoAssistente } from "@/modules/assistente/acoes-consentimento-historico";
import { CONSENTIMENTO } from "@/modules/assistente/textos";

// A tela do aviso, antes da primeira pergunta (plano 04-27; UI-SPEC "Tela 2"; ASST-15, AD-09; T-04-76). Aparece no lugar do formulário em
// `/assistente` enquanto o Estudante não aceitou a versão ATUAL do aviso do Assistente: sem aceite não há campo de pergunta.
//
// O texto, a versão e o início do hash chegam do servidor por props (já escritos): este componente NÃO importa a origem do texto (ela calcula o
// hash com node:crypto e é território de servidor, `sem-node-no-cliente.test.ts`). O aceite é um POST por Server Action que leva só a versão
// que ESTA tela mostrou; o servidor recusa se já é outra (o aviso mudou enquanto se lia) e grava versão e hash lidos dele mesmo.
//
// O texto é PROVISÓRIO enquanto `provisorio` for verdadeiro: a marca fica visível acima do aviso e a tela nunca o apresenta como confirmado
// pelo dono. A versão e o hash só aparecem em "Detalhes do aviso", nunca no corpo do texto nem em mensagem de erro. O foco inicial é o título
// (nunca o botão de aceitar). Depois do aceite a página se recarrega e o foco vai ao campo da pergunta.

const TEXTOS = {
  eyebrow: "Assistente",
  voltar: "Voltar",
  detalhes: "Detalhes do aviso",
  aceitar: "Aceitar e continuar",
  aceitando: "Aceitando…",
  historico: "Ver meu histórico",
  dados: "Meus dados",
  erros: {
    "aviso-mudou": "O aviso mudou enquanto você lia. Leia de novo para continuar.",
    falha: "Não conseguimos registrar o seu aceite. Tente de novo.",
    conexao: "Sem conexão. Tente de novo quando a conexão voltar.",
  },
} as const;

type Erro = keyof typeof TEXTOS.erros;

type Props = {
  /** A versão do texto que esta tela mostra (vai no formulário; o servidor recusa se já é outra). */
  versao: string;
  /** O aviso, uma frase por parágrafo, na ordem. */
  paragrafos: readonly string[];
  /** Os primeiros 12 caracteres do hash do texto mostrado (só em "Detalhes do aviso"). */
  hashCurto: string;
  /** O texto ainda é o provisório do dono: a marca fica visível. */
  provisorio: boolean;
};

const ID_DO_CAMPO_DA_PERGUNTA = "pergunta-do-assistente";

function Voltar({ className }: { className?: string }) {
  return (
    <Button asChild variant="ghost" className={className}>
      <Link href="/trilhas">
        <ArrowLeft aria-hidden="true" strokeWidth={1.5} />
        {TEXTOS.voltar}
      </Link>
    </Button>
  );
}

export function ConsentimentoDoAssistente({ versao, paragrafos, hashCurto, provisorio }: Props) {
  const router = useRouter();
  const titulo = useRef<HTMLHeadingElement>(null);
  const aceitou = useRef(false);
  const [pendente, setPendente] = useState(false);
  const [erro, setErro] = useState<Erro | null>(null);

  // Foco inicial no título, nunca no botão de aceitar.
  useEffect(() => {
    titulo.current?.focus();
  }, []);

  // Depois do aceite a página se recarrega e ESTE componente sai da tela: o foco vai ao campo da pergunta, que passa a existir no mesmo instante.
  useEffect(
    () => () => {
      if (aceitou.current) {
        setTimeout(() => document.getElementById(ID_DO_CAMPO_DA_PERGUNTA)?.focus(), 0);
      }
    },
    [],
  );

  async function aoEnviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (pendente) return;
    const dados = new FormData(evento.currentTarget);
    setPendente(true);
    setErro(null);
    try {
      const r = await aceitarConsentimentoDoAssistente(dados);
      if (r.ok) {
        aceitou.current = true;
        // Fica "Aceitando…" até a página nova trocar esta tela pelo formulário.
        router.refresh();
        return;
      }
      setErro(r.erro);
      // O aviso mudou: a página volta a ser lida no servidor e traz o texto novo.
      if (r.erro === "aviso-mudou") router.refresh();
    } catch {
      // A chamada nem chegou ao servidor (ou ele caiu): nada do erro é lido.
      setErro(typeof navigator !== "undefined" && !navigator.onLine ? "conexao" : "falha");
    }
    setPendente(false);
  }

  return (
    <section
      data-slot="consentimento-do-assistente"
      aria-labelledby="titulo-do-aviso"
      className="flex max-w-[calc(25.5*var(--text-leitura))] flex-col gap-6"
    >
      <Voltar className="-ml-4 self-start" />
      <header className="flex flex-col items-start gap-3">
        <p className="text-label text-rubric">{TEXTOS.eyebrow}</p>
        <h1 id="titulo-do-aviso" ref={titulo} tabIndex={-1} className="text-display outline-none">
          {CONSENTIMENTO.titulo}
        </h1>
        {provisorio ? <MarcaProvisoria /> : null}
      </header>
      <div className="flex flex-col gap-4">
        {paragrafos.map((p) => (
          <p key={p} className="text-leitura [overflow-wrap:anywhere]">
            {p}
          </p>
        ))}
      </div>
      <Collapsible className="flex flex-col gap-2">
        <CollapsibleTrigger className="text-meta group flex min-h-11 w-fit items-center gap-2 rounded-sm text-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&[data-state=open]>svg]:rotate-180">
          {TEXTOS.detalhes}
          <ChevronDown
            aria-hidden="true"
            strokeWidth={1.5}
            className="size-4 transition-transform duration-200"
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="text-meta text-ink-muted [overflow-wrap:anywhere]">
            Versão <Algarismos>{versao}</Algarismos> · <Algarismos>{hashCurto}</Algarismos>
          </p>
        </CollapsibleContent>
      </Collapsible>
      <form onSubmit={aoEnviar} noValidate className="flex flex-col gap-4">
        <input type="hidden" name="versao" value={versao} />
        {erro ? (
          <StatusMessage tipo={erro === "aviso-mudou" ? "aviso" : "erro"}>
            {TEXTOS.erros[erro]}
          </StatusMessage>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          className="w-full sm:w-fit"
          pendente={pendente}
          rotuloPendente={TEXTOS.aceitando}
        >
          {TEXTOS.aceitar}
        </Button>
      </form>
      <nav
        aria-label="Outras páginas"
        className="-ml-4 flex flex-col items-start gap-2 sm:flex-row"
      >
        <Button asChild variant="ghost">
          <Link href="/assistente/historico">{TEXTOS.historico}</Link>
        </Button>
        <Button asChild variant="ghost">
          <Link href="/conta">{TEXTOS.dados}</Link>
        </Button>
        <Voltar />
      </nav>
    </section>
  );
}
