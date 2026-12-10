"use client";

import Link from "next/link";
import {
  type FormEvent,
  type KeyboardEvent,
  useActionState,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { StatusMessage } from "@/components/estado/status-message";
import { CamposDeHumano, useFichaDeTempo } from "@/components/formulario/campos-de-humano";
import { Algarismos } from "@/components/ui/algarismos";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { RECUSA_DE_HUMANO } from "@/lib/humano-comum";
import { type EstadoDoRetorno, enviarRetornoAcao } from "@/modules/retornos/acoes";
import { normalizarTexto } from "@/modules/retornos/campos";
import { semQuedaDeTransporte } from "./enviar-sem-queda";

// Formulário de envio do Retorno (RET-01, RET-02; AD6-02, AD6-36; UI-SPEC 06 Tela 1; T-06-28, T-06-29). O que a pessoa escreve vive SÓ em
// memória deste componente: nunca na URL (Server Action, o corpo vai por POST), nunca em storage, log ou atributo de dado. Não há campo de
// arquivo. A validação que vale é a do servidor; aqui só se recusa o que está vazio, sem ir à rede, e se mostra o contador. Em todo erro o
// texto digitado fica (o servidor devolve os `valores` só nos erros). Os textos chegam prontos da página: este módulo não importa `textos.ts`.

const enviarSemQueda = semQuedaDeTransporte(enviarRetornoAcao);

type CampoDeTexto = "texto" | "referencia";
const CAMPOS = ["tipo", "alvo", "texto", "referencia"] as const;
type Campo = (typeof CAMPOS)[number];
const OBRIGATORIOS: readonly Campo[] = ["tipo", "alvo", "texto"];

type Opcao = { valor: string; rotulo: string };

export type TextosDoFormulario = {
  rotulos: Record<Campo, string>;
  ajudas: Record<Campo, string>;
  tetos: Record<CampoDeTexto, number>;
  opcoesDoTipo: readonly Opcao[];
  opcoesDoAlvo: readonly Opcao[];
  /** Mensagem por campo e problema, já montada por `mensagemDeCampo` (sem a palavra de abertura). */
  mensagens: Record<Campo, Record<string, string>>;
  enviado: string;
  limite: string;
  limiteDoDia: string;
  repetido: string;
  falha: string;
};

type Valores = Record<Campo, string>;
const VAZIOS: Valores = { tipo: "", alvo: "", texto: "", referencia: "" };
const INICIAL: EstadoDoRetorno = { situacao: "inicial" };

/** Pontos de código DEPOIS do colapso de espaços (AD6-35): a mesma função que o servidor usa. Vazio ou caractere proibido: conta o bruto. */
function contar(bruto: string, umaLinha: boolean): number {
  const n = normalizarTexto(bruto, umaLinha);
  return Array.from(n.ok ? n.texto : bruto).length;
}

function Contador({
  id,
  bruto,
  teto,
  umaLinha,
}: {
  id: string;
  bruto: string;
  teto: number;
  umaLinha: boolean;
}) {
  const n = contar(bruto, umaLinha);
  const falta = teto - n;
  const aviso = n >= Math.ceil(teto * 0.9);
  return (
    <>
      <p id={id} className="text-meta text-ink-muted">
        <Algarismos>{`${n} de ${teto} caracteres`}</Algarismos>
      </p>
      {aviso ? (
        <p role="status" className="sr-only">
          {falta <= 0 ? "Limite de caracteres atingido" : `Faltam ${falta} caracteres`}
        </p>
      ) : null}
    </>
  );
}

type Props = {
  textos: TextosDoFormulario;
  /** Pré-preenchimento já validado pela página (`marca.ts`); vale só na primeira geração: "Enviar outro" recomeça vazio. */
  inicial?: Partial<Record<"tipo" | "alvo", string>>;
  /**
   * O conteúdo marcado ("Informar um erro"): o token (já validado pela página) vai num campo ESCONDIDO e o campo "Referência" some; o
   * título vem do conteúdo. "Enviar outro" recomeça sem marca.
   */
  marca?: { token: string; sobre: string };
  /** A ficha de tempo da verificação de humano, emitida pela página (servidor); o servidor a troca por uma nova ao recusar. */
  ficha: string;
};

/** O ÚNICO ponto de reinício: "Enviar outro" troca a `key` e o React remonta tudo (estado da ação incluído). */
export function FormularioDeRetorno(props: Props) {
  const [geracao, setGeracao] = useState(0);
  const { inicial, marca, ...resto } = props;
  return (
    <FormularioDoRetorno
      key={geracao}
      {...resto}
      {...(geracao === 0 && inicial ? { inicial } : {})}
      {...(geracao === 0 && marca ? { marca } : {})}
      aoReiniciar={() => setGeracao((g) => g + 1)}
    />
  );
}

function FormularioDoRetorno({
  textos,
  ficha,
  inicial,
  marca,
  aoReiniciar,
}: Props & { aoReiniciar: () => void }) {
  const [estado, acao, emAcao] = useActionState(enviarSemQueda, INICIAL);
  const [, iniciar] = useTransition();
  const fichaEmVigor = useFichaDeTempo(
    ficha,
    estado.situacao === "erro" ? estado.fichaNova : undefined,
  );
  // A ação é chamada à mão (não por `action=` no form): assim o React não REINICIA o formulário depois de cada resposta, e os campos
  // (rádios inclusive) ficam como a pessoa os deixou também nos erros.
  const pendente = emAcao;
  const id = useId();
  const [valores, setValores] = useState<Valores>({ ...VAZIOS, ...inicial });
  const [locais, setLocais] = useState<Partial<Record<Campo, string>>>({});
  const [dispensados, setDispensados] = useState<ReadonlySet<Campo>>(new Set());
  const [estadoVisto, setEstadoVisto] = useState<EstadoDoRetorno>(INICIAL);
  // O botão só vale depois de a página hidratar.
  const [pronto, setPronto] = useState(false);
  useEffect(() => setPronto(true), []);
  const resumo = useRef<HTMLDivElement>(null);
  const confirmacao = useRef<HTMLHeadingElement>(null);

  // Estado novo da ação: os valores devolvidos pelo servidor (só nos erros) voltam aos campos, e os erros do servidor voltam a valer.
  if (estado !== estadoVisto) {
    setEstadoVisto(estado);
    setDispensados(new Set());
    if (estado.situacao === "erro" && estado.valores) {
      const v = estado.valores;
      setValores({ tipo: v.tipo, alvo: v.alvo, texto: v.texto, referencia: v.referencia });
    }
  }

  const idDe = (c: Campo) => `${id}-${c}`;
  const foco = (c: Campo) => {
    const alvo =
      c === "tipo" || c === "alvo"
        ? document.querySelector<HTMLElement>(`#${CSS.escape(idDe(c))} input`)
        : document.getElementById(idDe(c));
    alvo?.focus();
  };

  // Erro do servidor por campo (só `invalido` com campo conhecido); qualquer outro vira o aviso de falha abaixo.
  const campoDoServidor: Campo | null =
    estado.situacao === "erro" &&
    estado.motivo === "invalido" &&
    CAMPOS.some((c) => c === estado.campo)
      ? (estado.campo as Campo)
      : null;
  const erros: Partial<Record<Campo, string>> = {};
  if (campoDoServidor && !dispensados.has(campoDoServidor) && estado.situacao === "erro") {
    erros[campoDoServidor] =
      textos.mensagens[campoDoServidor][estado.problema ?? "forma"] ??
      textos.mensagens[campoDoServidor].forma;
  }
  for (const c of CAMPOS) {
    const l = locais[c];
    if (l && !dispensados.has(c)) erros[c] = l;
  }
  const comErro = CAMPOS.filter((c) => erros[c]);

  const aviso: "limite" | "limite-do-dia" | "repetido" | "falha" | "humano" | null =
    estado.situacao !== "erro"
      ? null
      : estado.motivo === "limite" ||
          estado.motivo === "limite-do-dia" ||
          estado.motivo === "repetido" ||
          estado.motivo === "falha" ||
          estado.motivo === "humano"
        ? estado.motivo
        : campoDoServidor === null
          ? "falha"
          : null;

  // Foco depois de cada resposta do servidor: um campo com erro → o campo; vários → o resumo; enviado → o h2 de confirmação.
  // biome-ignore lint/correctness/useExhaustiveDependencies: só reage a uma resposta nova da ação
  useEffect(() => {
    if (estado.situacao === "ok") confirmacao.current?.focus();
    else if (campoDoServidor) foco(campoDoServidor);
  }, [estado]);

  function alterar(c: Campo, v: string) {
    setValores((a) => ({ ...a, [c]: v }));
    setDispensados((a) => new Set(a).add(c));
  }

  function aoEnviar(e: FormEvent<HTMLFormElement>) {
    if (!pronto || pendente) {
      e.preventDefault();
      return;
    }
    const vazios: Partial<Record<Campo, string>> = {};
    for (const c of OBRIGATORIOS) {
      if (valores[c].trim() === "") vazios[c] = textos.mensagens[c].vazio;
    }
    const campos = CAMPOS.filter((c) => vazios[c]);
    if (campos.length === 0) {
      setLocais({});
      e.preventDefault();
      const dados = new FormData(e.currentTarget);
      iniciar(() => acao(dados));
      return;
    }
    // Faltou algo: não vai à rede; o que foi escrito fica.
    e.preventDefault();
    setLocais(vazios);
    setDispensados(new Set());
    const primeiro = campos[0];
    setTimeout(() => {
      if (campos.length > 1) resumo.current?.focus();
      else if (primeiro) foco(primeiro);
    }, 0);
  }

  // Enter num campo de uma linha não envia: o envio é pelo botão.
  function semEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") e.preventDefault();
  }

  if (estado.situacao === "ok") {
    return (
      <div className="flex flex-col gap-4">
        <h2 ref={confirmacao} tabIndex={-1} className="text-heading outline-none">
          Retorno enviado
        </h2>
        <StatusMessage tipo="sucesso">{textos.enviado}</StatusMessage>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button asChild variant="secondary">
            <Link href="/retornos">Ver meus retornos</Link>
          </Button>
          <Button variant="ghost" onClick={aoReiniciar}>
            Enviar outro
          </Button>
        </div>
      </div>
    );
  }

  const ver = (
    <Button asChild variant="secondary">
      <Link href="/retornos">Ver meus retornos</Link>
    </Button>
  );

  function grupo(c: "tipo" | "alvo", opcoes: readonly Opcao[]) {
    const descritores = [`${idDe(c)}-ajuda`, erros[c] ? `${idDe(c)}-erro` : ""]
      .filter(Boolean)
      .join(" ");
    return (
      <FieldSet
        id={idDe(c)}
        aria-invalid={erros[c] ? true : undefined}
        aria-describedby={descritores}
        disabled={pendente}
      >
        <FieldLegend>{textos.rotulos[c]}</FieldLegend>
        {erros[c] ? (
          <div id={`${idDe(c)}-erro`}>
            <StatusMessage tipo="erro">{erros[c]}</StatusMessage>
          </div>
        ) : null}
        <div className="flex flex-col gap-1">
          {opcoes.map((o) => (
            <label
              key={o.valor}
              className="text-ui inline-flex min-h-11 w-fit cursor-pointer items-center gap-1"
            >
              {/* O próprio `<input>` mede 44 px (alvo de toque, medido pela varredura de reflow); o disco de 24 px é desenhado dentro dele
                  (anel de 2 px; marcado, ponto de 12 px). Em modo de alto contraste (`forced-colors`) o desenho de fundo é descartado, então
                  volta o rádio nativo. */}
              <input
                type="radio"
                name={c}
                value={o.valor}
                checked={valores[c] === o.valor}
                onChange={() => alterar(c, o.valor)}
                className="size-11 shrink-0 cursor-pointer appearance-none rounded-full text-ink [background:radial-gradient(circle,transparent_0_10px,currentColor_10px_12px,transparent_12px)] checked:[background:radial-gradient(circle,currentColor_0_6px,transparent_6px_10px,currentColor_10px_12px,transparent_12px)] forced-colors:appearance-auto focus-visible:outline-2 focus-visible:outline-offset-[-10px] focus-visible:outline-ring"
              />
              {o.rotulo}
            </label>
          ))}
        </div>
        <FieldDescription id={`${idDe(c)}-ajuda`}>{textos.ajudas[c]}</FieldDescription>
      </FieldSet>
    );
  }

  function texto(c: CampoDeTexto, grande: boolean) {
    const descritores = [
      `${idDe(c)}-ajuda`,
      `${idDe(c)}-contador`,
      erros[c] ? `${idDe(c)}-erro` : "",
    ]
      .filter(Boolean)
      .join(" ");
    const comum = {
      id: idDe(c),
      name: c,
      value: valores[c],
      readOnly: pendente,
      "aria-invalid": erros[c] ? (true as const) : undefined,
      "aria-describedby": descritores,
    };
    return (
      <Field>
        <FieldLabel htmlFor={idDe(c)}>{textos.rotulos[c]}</FieldLabel>
        {grande ? (
          <Textarea {...comum} className="min-h-32" onChange={(e) => alterar(c, e.target.value)} />
        ) : (
          <Input
            {...comum}
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            onKeyDown={semEnter}
            onChange={(e) => alterar(c, e.target.value)}
          />
        )}
        <FieldDescription id={`${idDe(c)}-ajuda`}>{textos.ajudas[c]}</FieldDescription>
        <Contador
          id={`${idDe(c)}-contador`}
          bruto={valores[c]}
          teto={textos.tetos[c]}
          umaLinha={!grande}
        />
        {erros[c] ? (
          <div id={`${idDe(c)}-erro`}>
            <StatusMessage tipo="erro">{erros[c]}</StatusMessage>
          </div>
        ) : null}
      </Field>
    );
  }

  return (
    <form method="post" onSubmit={aoEnviar} noValidate className="flex flex-col gap-6">
      {marca ? (
        <div className="flex flex-col items-start gap-1" data-slot="sobre-o-conteudo">
          <p className="text-ui [overflow-wrap:anywhere]">
            <span className="text-label text-ink-muted">Sobre: </span>
            {marca.sobre}
          </p>
          <p className="text-meta text-ink-muted" data-slot="alvo-fixo">
            {textos.opcoesDoAlvo.find((o) => o.valor === valores.alvo)?.rotulo}
          </p>
          {/* Link comum para a tela limpa: funciona sem JavaScript. */}
          <Link
            href="/retornos/enviar"
            className="text-meta inline-flex min-h-11 items-center text-ink-muted underline underline-offset-2"
          >
            Não é sobre isto
          </Link>
        </div>
      ) : null}
      {comErro.length > 1 ? (
        <div ref={resumo} tabIndex={-1} data-slot="resumo-de-erros" className="outline-none">
          {/* A lista vai em `acao`: o StatusMessage embrulha `children` num <p>, e <ul> dentro de <p> é HTML inválido (erro de hidratação). */}
          <StatusMessage
            tipo="erro"
            acao={
              <ul className="flex flex-col">
                {comErro.map((c) => (
                  <li key={c}>
                    <a
                      href={`#${idDe(c)}`}
                      className="inline-flex min-h-11 items-center underline"
                      onClick={(e) => {
                        e.preventDefault();
                        foco(c);
                      }}
                    >
                      {textos.rotulos[c].replace(" (opcional)", "")}
                    </a>
                  </li>
                ))}
              </ul>
            }
          >
            {`Corrija ${comErro.length} campos antes de enviar.`}
          </StatusMessage>
        </div>
      ) : null}
      {aviso === "limite" ? (
        <StatusMessage tipo="aviso" acao={ver}>
          {textos.limite}
        </StatusMessage>
      ) : null}
      {aviso === "repetido" ? (
        <StatusMessage tipo="aviso" acao={ver}>
          {textos.repetido}
        </StatusMessage>
      ) : null}
      {aviso === "limite-do-dia" ? (
        <StatusMessage tipo="aviso" acao={ver}>
          {textos.limiteDoDia}
        </StatusMessage>
      ) : null}
      {aviso === "falha" ? <StatusMessage tipo="erro">{textos.falha}</StatusMessage> : null}
      {aviso === "humano" ? <StatusMessage tipo="erro">{RECUSA_DE_HUMANO}</StatusMessage> : null}

      {grupo("tipo", textos.opcoesDoTipo)}
      {marca ? (
        // Com marca o alvo é FIXO (mostrado como texto no bloco "Sobre"); vai escondido. O servidor continua sendo a regra: se o alvo não
        // bater com o tipo da marca, a marca é descartada (`acoes.ts`).
        <input type="hidden" name="alvo" value={valores.alvo} />
      ) : (
        grupo("alvo", textos.opcoesDoAlvo)
      )}
      {texto("texto", true)}
      {marca ? (
        // `marca` é o CAMPO_DA_MARCA de `marca.ts` (literal aqui: importar o módulo levaria a tabela de livros ao cliente).
        <input type="hidden" name="marca" value={marca.token} />
      ) : (
        texto("referencia", false)
      )}
      <CamposDeHumano escopo="retorno" ficha={fichaEmVigor} />

      <Button
        type="submit"
        variant="primary"
        className="min-h-12 w-full sm:w-fit"
        aria-busy={pendente}
        aria-disabled={!pronto || pendente || undefined}
        disabled={!pronto || pendente}
      >
        {pendente ? "Enviando…" : "Enviar retorno"}
      </Button>
    </form>
  );
}
