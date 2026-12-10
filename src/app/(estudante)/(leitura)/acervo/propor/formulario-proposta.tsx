"use client";

import Link from "next/link";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import { CamposDeHumano } from "@/components/formulario/campos-de-humano";
import { Algarismos } from "@/components/ui/algarismos";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA, RECUSA_DE_HUMANO } from "@/lib/humano-comum";
import { CREDITO_NA_PROPOSTA } from "@/modules/credito-de-fonte/textos";
import { enviarPropostaAction } from "@/modules/propostas-de-fonte/acoes";

// Formulário de envio da Proposta de fonte (PROP-01, PROP-02; AD5-05, AD5-10; UI-SPEC Tela 1; T-05-42, T-05-43).
// O que o Estudante digita vive SÓ em memória deste componente: nunca na URL (o formulário é `method="post"`, o botão só vale depois de
// hidratar e o envio é uma Server Action com um OBJETO de textos), nunca em storage, log ou atributo de dado. Não há campo de arquivo.
// O endereço é só um valor de campo: nunca vira `href` e nunca é aberto. Todo texto sai como texto React. A validação que vale é a do
// servidor; aqui só se recusa o campo vazio (sem ir à rede). Os textos chegam prontos da página (a fonte é `textos.ts`).

const CAMPOS = ["autor", "titulo", "edicao", "motivo", "endereco"] as const;
type Campo = (typeof CAMPOS)[number];
const OBRIGATORIOS: readonly Campo[] = ["autor", "titulo", "edicao", "motivo"];

export type TextosDoFormulario = {
  rotulos: Record<Campo, string>;
  ajudas: Record<Campo, string>;
  tetos: Record<Campo, number>;
  /** Mensagem por campo e problema, já montada por `mensagemDeCampo` (sem a palavra de abertura). */
  mensagens: Record<Campo, Record<string, string>>;
  /** O crédito opcional: o teto do nome e a mensagem por problema (montada por `mensagemDeCampo`, sem a palavra de abertura). */
  credito: { teto: number; mensagens: Record<string, string> };
  enviada: string;
  limite: string;
  limiteDoDia: string;
  duplicada: string;
  falha: string;
};

type Valores = Record<Campo, string>;
const VAZIOS: Valores = { autor: "", titulo: "", edicao: "", motivo: "", endereco: "" };
type Aviso = "limite" | "limite-do-dia" | "duplicada" | "falha" | "humano" | null;

// A unidade é a do servidor (`lerProposta`: `Array.from(t).length`, PONTOS DE CÓDIGO) e o teto é o mesmo `LIMITES`. O `maxlength` nativo
// conta unidades UTF-16 (um caractere suplementar vale 2) e divergiria do contador e do servidor; por isso não é usado: o limite é
// imposto aqui, em pontos de código, SEM inferir onde foi a edição: a alteração que faria o valor passar do teto é rejeitada INTEIRA (o valor
// anterior fica e um aviso fixo aparece); a que cabe entra como veio; apagar sempre entra. Nada do que já estava no campo é descartado.
const contar = (s: string) => Array.from(s.normalize("NFC")).length;
function Contador({ id, texto, teto }: { id: string; texto: string; teto: number }) {
  const n = contar(texto);
  const falta = teto - n;
  const aviso90 = n >= Math.ceil(teto * 0.9);
  return (
    <>
      <p id={id} className="text-meta text-ink-muted">
        <Algarismos>{`${n} de ${teto} caracteres`}</Algarismos>
      </p>
      {aviso90 ? (
        <p role="status" className="sr-only">
          {falta <= 0 ? "Limite de caracteres atingido" : `Faltam ${falta} caracteres`}
        </p>
      ) : null}
    </>
  );
}

type Props = {
  origem: "formulario" | "assistente";
  textos: TextosDoFormulario;
  /** A ficha de tempo da verificação de humano, emitida pela página (servidor); o servidor a troca por uma nova ao recusar. */
  ficha: string;
};

/**
 * O ÚNICO ponto de reinício: "Propor outra" troca a `key` do formulário e o React o REMONTA do zero. Todo estado (valores, erros, aviso de
 * limite, aviso de envio, "enviada", `pronto`, foco) nasce de novo; nenhum estado de uma edição anterior sobrevive, inclusive os que
 * forem acrescentados depois (não há lista de estados para lembrar de zerar).
 */
export function FormularioProposta(props: Props) {
  const [geracao, setGeracao] = useState(0);
  return (
    <FormularioDaProposta key={geracao} {...props} aoReiniciar={() => setGeracao((g) => g + 1)} />
  );
}

function FormularioDaProposta({
  origem,
  textos,
  ficha,
  aoReiniciar,
}: Props & { aoReiniciar: () => void }) {
  const [valores, setValores] = useState<Valores>(VAZIOS);
  const [barrado, setBarrado] = useState<Partial<Record<Campo, boolean>>>({});
  const [erros, setErros] = useState<Partial<Record<Campo, string>>>({});
  const [aviso, setAviso] = useState<Aviso>(null);
  const [enviando, setEnviando] = useState(false);
  const [enviada, setEnviada] = useState(false);
  // O crédito é opcional e começa DESMARCADO (anônimo): só a pessoa o pede, e o nome é o que ela escolher (nunca o e-mail da conta).
  const [creditar, setCreditar] = useState(false);
  const [nomeCredito, setNomeCredito] = useState("");
  const [erroCredito, setErroCredito] = useState<string | undefined>(undefined);
  const [barradoCredito, setBarradoCredito] = useState(false);
  // A ficha de tempo: a da página até o servidor recusar e devolver uma nova (senão a mesma ficha vencida seria reenviada para sempre).
  const [fichaEmVigor, setFicha] = useState(ficha);
  // O botão só vale depois de a página hidratar: enviado antes, o POST nativo não levaria o texto à URL (`method="post"`), mas ninguém o trataria.
  const [pronto, setPronto] = useState(false);
  useEffect(() => setPronto(true), []);
  const resumo = useRef<HTMLDivElement>(null);
  const confirmacao = useRef<HTMLHeadingElement>(null);

  const idDe = (c: Campo) => `propor-${c}`;
  const foco = (c: Campo) => document.getElementById(idDe(c))?.focus();
  const focoDoCredito = () => document.getElementById("propor-credito-nome")?.focus();

  function aoDigitarCredito(v: string) {
    // Mesma regra dos outros campos: o que passaria do teto (em pontos de código) é rejeitado inteiro e o aviso fixo aparece.
    if (contar(v) > textos.credito.teto) {
      setBarradoCredito(true);
      return;
    }
    setBarradoCredito(false);
    setNomeCredito(v);
    if (erroCredito) setErroCredito(undefined);
  }

  useEffect(() => {
    if (enviada) confirmacao.current?.focus();
  }, [enviada]);

  function aoDigitar(c: Campo, v: string) {
    if (contar(v) > textos.tetos[c]) {
      // Passaria do teto: a alteração inteira é rejeitada (o campo controlado volta ao valor anterior) e o aviso fixo aparece.
      setBarrado((a) => ({ ...a, [c]: true }));
      return;
    }
    setBarrado((a) => ({ ...a, [c]: false }));
    setValores((a) => ({ ...a, [c]: v }));
    if (erros[c]) setErros((a) => ({ ...a, [c]: undefined }));
  }

  function mostrarErros(novos: Partial<Record<Campo, string>>) {
    setErros(novos);
    const campos = CAMPOS.filter((c) => novos[c]);
    if (campos.length === 1) {
      const primeiro = campos[0];
      setTimeout(() => primeiro && foco(primeiro), 0);
    } else if (campos.length > 1) {
      setTimeout(() => resumo.current?.focus(), 0);
    }
  }

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!pronto || enviando) return;
    setAviso(null);
    const vazios: Partial<Record<Campo, string>> = {};
    for (const c of OBRIGATORIOS) {
      if (valores[c].trim() === "") vazios[c] = textos.mensagens[c].vazio;
    }
    if (creditar && nomeCredito.trim() === "") {
      mostrarErros(vazios);
      setErroCredito(textos.credito.mensagens.vazio);
      if (Object.keys(vazios).length === 0) setTimeout(() => focoDoCredito(), 0);
      return;
    }
    if (Object.keys(vazios).length > 0) {
      setErroCredito(undefined);
      mostrarErros(vazios);
      return;
    }
    setErroCredito(undefined);
    setErros({});
    setEnviando(true);
    const dados: Record<string, string> = {
      autor: valores.autor,
      titulo: valores.titulo,
      edicao: valores.edicao,
      motivo: valores.motivo,
      origem,
    };
    if (valores.endereco.trim() !== "") dados.endereco = valores.endereco;
    // Só vai quando a caixa está marcada: ausente = anônimo. O servidor valida o nome pela mesma porta dos outros campos.
    if (creditar) dados.creditoNome = nomeCredito;
    // Os dois campos da verificação de humano são lidos do formulário (a armadilha só quem a preenche altera) e seguem junto, fora dos textos.
    // Lidos pelo elemento, não por `FormData`: a guarda de arquivo do plano 05-21 acusa o identificador, e aqui só há texto.
    for (const nome of [CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA]) {
      const campo = e.currentTarget.elements.namedItem(nome);
      if (campo instanceof HTMLInputElement) dados[nome] = campo.value;
    }
    try {
      const r = await enviarPropostaAction(dados);
      if (r.ok) {
        setValores(VAZIOS);
        setCreditar(false);
        setNomeCredito("");
        setEnviada(true);
      } else if (r.motivo === "invalida" && r.campo === "creditoNome") {
        setErroCredito(textos.credito.mensagens[r.problema] ?? textos.credito.mensagens.forma);
        setTimeout(() => focoDoCredito(), 0);
      } else if (r.motivo === "invalida") {
        const c = CAMPOS.find((x) => x === r.campo);
        const msg = c ? textos.mensagens[c][r.problema] : undefined;
        if (c && msg) mostrarErros({ [c]: msg });
        else setAviso("falha");
      } else {
        if (r.motivo === "humano") setFicha(r.fichaNova);
        setAviso(r.motivo);
      }
    } catch {
      // A chamada nem chegou ao servidor (rede). O texto fica; nada é registrado aqui.
      setAviso("falha");
    } finally {
      setEnviando(false);
    }
  }

  // Enter num campo de uma linha não envia (evita envio no meio do preenchimento): o envio é pelo botão.
  function semEnter(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter") e.preventDefault();
  }

  if (enviada) {
    return (
      <div className="flex flex-col gap-4">
        <h2 ref={confirmacao} tabIndex={-1} className="text-heading outline-none">
          Proposta enviada
        </h2>
        <StatusMessage tipo="sucesso">{textos.enviada}</StatusMessage>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button asChild variant="secondary">
            <Link href="/acervo/propostas">Ver minhas propostas</Link>
          </Button>
          <Button variant="ghost" onClick={aoReiniciar}>
            Propor outra
          </Button>
        </div>
      </div>
    );
  }

  const comErro = CAMPOS.filter((c) => erros[c]);

  function campo(c: Campo, grande = false) {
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
      readOnly: enviando,
      "aria-invalid": erros[c] ? (true as const) : undefined,
      "aria-describedby": barrado[c] ? `${descritores} ${idDe(c)}-limite` : descritores,
    };
    return (
      <Field>
        <FieldLabel htmlFor={idDe(c)}>{textos.rotulos[c]}</FieldLabel>
        {grande ? (
          <Textarea
            {...comum}
            className="min-h-32"
            onChange={(e) => aoDigitar(c, e.target.value)}
          />
        ) : (
          <Input
            {...comum}
            type="text"
            autoComplete="off"
            autoCapitalize={c === "endereco" ? "none" : undefined}
            inputMode={c === "endereco" ? "url" : undefined}
            spellCheck={c === "endereco" ? false : undefined}
            onKeyDown={semEnter}
            onChange={(e) => aoDigitar(c, e.target.value)}
          />
        )}
        <FieldDescription id={`${idDe(c)}-ajuda`}>{textos.ajudas[c]}</FieldDescription>
        <Contador id={`${idDe(c)}-contador`} texto={valores[c]} teto={textos.tetos[c]} />
        {barrado[c] ? (
          <p id={`${idDe(c)}-limite`} role="status" className="text-meta text-ink">
            {`O limite de ${textos.tetos[c]} caracteres foi atingido; o que passaria dele não foi inserido.`}
          </p>
        ) : null}
        {erros[c] ? (
          <div id={`${idDe(c)}-erro`}>
            <StatusMessage tipo="erro">{erros[c]}</StatusMessage>
          </div>
        ) : null}
      </Field>
    );
  }

  const ver = (
    <Button asChild variant="secondary">
      <Link href="/acervo/propostas">Ver minhas propostas</Link>
    </Button>
  );

  return (
    <form method="post" onSubmit={enviar} noValidate className="flex flex-col gap-6">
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
      {aviso === "duplicada" ? (
        <StatusMessage tipo="aviso" acao={ver}>
          {textos.duplicada}
        </StatusMessage>
      ) : null}
      {aviso === "limite-do-dia" ? (
        <StatusMessage tipo="aviso" acao={ver}>
          {textos.limiteDoDia}
        </StatusMessage>
      ) : null}
      {aviso === "falha" ? <StatusMessage tipo="erro">{textos.falha}</StatusMessage> : null}
      {aviso === "humano" ? <StatusMessage tipo="erro">{RECUSA_DE_HUMANO}</StatusMessage> : null}

      {campo("autor")}
      {campo("titulo")}
      {campo("edicao")}
      {campo("motivo", true)}
      {campo("endereco")}
      <fieldset
        data-slot="credito-na-proposta"
        className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0"
      >
        <div className="flex items-start gap-1">
          <Checkbox
            id="propor-credito"
            checked={creditar}
            disabled={enviando}
            aria-describedby="propor-credito-ajuda"
            onCheckedChange={(v) => {
              setCreditar(v === true);
              if (v !== true) setErroCredito(undefined);
            }}
          />
          <div className="flex min-w-0 flex-col gap-1 pt-2.5">
            <FieldLabel htmlFor="propor-credito">{CREDITO_NA_PROPOSTA.caixa}</FieldLabel>
            <FieldDescription id="propor-credito-ajuda">
              {CREDITO_NA_PROPOSTA.ajudaDaCaixa}
            </FieldDescription>
          </div>
        </div>
        {creditar ? (
          <Field>
            <FieldLabel htmlFor="propor-credito-nome">
              {CREDITO_NA_PROPOSTA.rotuloDoNome}
            </FieldLabel>
            <Input
              id="propor-credito-nome"
              name="creditoNome"
              type="text"
              autoComplete="off"
              value={nomeCredito}
              readOnly={enviando}
              aria-invalid={erroCredito ? true : undefined}
              aria-describedby={[
                "propor-credito-nome-ajuda",
                "propor-credito-nome-contador",
                erroCredito ? "propor-credito-nome-erro" : "",
                barradoCredito ? "propor-credito-nome-limite" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              onKeyDown={semEnter}
              onChange={(e) => aoDigitarCredito(e.target.value)}
            />
            <FieldDescription id="propor-credito-nome-ajuda">
              {CREDITO_NA_PROPOSTA.ajudaDoNome}
            </FieldDescription>
            <Contador
              id="propor-credito-nome-contador"
              texto={nomeCredito}
              teto={textos.credito.teto}
            />
            {barradoCredito ? (
              <p id="propor-credito-nome-limite" role="status" className="text-meta text-ink">
                {`O limite de ${textos.credito.teto} caracteres foi atingido; o que passaria dele não foi inserido.`}
              </p>
            ) : null}
            {erroCredito ? (
              <div id="propor-credito-nome-erro">
                <StatusMessage tipo="erro">{erroCredito}</StatusMessage>
              </div>
            ) : null}
          </Field>
        ) : null}
      </fieldset>
      <CamposDeHumano escopo="proposta" ficha={fichaEmVigor} />

      <Button
        type="submit"
        variant="primary"
        className="w-full sm:w-fit"
        aria-busy={enviando}
        aria-disabled={!pronto || enviando || undefined}
        disabled={!pronto || enviando}
      >
        {enviando ? "Enviando…" : "Enviar proposta"}
      </Button>
    </form>
  );
}
