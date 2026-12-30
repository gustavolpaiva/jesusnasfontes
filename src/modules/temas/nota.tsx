"use client";

import { ChevronDown } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { SeloGrau } from "@/components/acervo/selo-grau";
import { SeloNivel } from "@/components/acervo/selo-nivel";
import { Algarismos } from "@/components/ui/algarismos";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { transliterar } from "@/modules/mapa/transliteracao";
import {
  CAMINHO_DO_TEMA,
  CHIP_PROPOSTA_POR_IA,
  ESTADO_DO_TESTEMUNHO,
  fraseDeLimite,
  ROTULO_DA_NOTA,
  ROTULO_DO_TIPO,
  TEXTOS_DA_NOTA,
} from "./textos";
import type { CitacaoDaNota, NotaLida, Testemunho } from "./tipos";

// A nota é a mesma na página do Tema e no Estudo (D7-07): uma só peça, sem versão abreviada. Todo texto de nota entra
// como texto React, nunca como marcação. O grego em caracteres gregos só aparece na nota de PALAVRA (O8): o trecho
// grego de uma nota de variante sai transliterado. Dentro de parágrafo só `span` (HTML inválido vira erro de
// hidratação no React 19).

const CLASSE_DO_CHIP =
  "text-label w-fit rounded-sm border border-dashed border-ink-muted px-2 py-1 text-ink-muted";
const QUEBRA = "[overflow-wrap:anywhere]";

export function ChipPropostaPorIa() {
  return (
    <span data-slot="proposta-por-ia" className={CLASSE_DO_CHIP}>
      {CHIP_PROPOSTA_POR_IA}
    </span>
  );
}

/** Transliteração de uma frase grega, palavra por palavra; nulo se alguma letra não tiver regra (nunca grego). */
function transliterarTrecho(trecho: string): string | null {
  try {
    const palavras = trecho
      .split(/\s+/u)
      .map((p) => p.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, ""))
      .filter((p) => p.length > 0)
      .map((p) => transliterar(p));
    return palavras.length > 0 ? palavras.join(" ") : null;
  } catch {
    return null;
  }
}

function langDoIdioma(idioma: CitacaoDaNota["idioma"]): string {
  return idioma === "en" ? "en" : "pt-BR";
}

function Trecho({ citacao, tipo }: { citacao: CitacaoDaNota; tipo: NotaLida["tipo"] }) {
  const { trecho, idioma } = citacao;
  if (trecho === null || trecho === "") return null;
  const classeDoQ = `text-leitura mt-2 block border-l-2 border-ink pl-4 ${QUEBRA}`;

  if (idioma === "grc") {
    if (tipo === "palavra") {
      return (
        <>
          <q lang="grc" data-slot="trecho-citado" className={`grego ${classeDoQ}`}>
            {trecho}
          </q>
          <p className="text-meta text-ink-muted">{TEXTOS_DA_NOTA.trechoEmGrego}</p>
        </>
      );
    }
    const latino = transliterarTrecho(trecho);
    if (latino === null) return null;
    return (
      <>
        <q lang="grc-Latn" translate="no" data-slot="trecho-citado" className={classeDoQ}>
          {latino}
        </q>
        <p className="text-meta text-ink-muted">{TEXTOS_DA_NOTA.trechoEmGregoTransliterado}</p>
      </>
    );
  }

  return (
    <>
      <q lang={langDoIdioma(idioma)} data-slot="trecho-citado" className={classeDoQ}>
        {trecho}
      </q>
      {idioma === "en" ? (
        <p className="text-meta text-ink-muted">{TEXTOS_DA_NOTA.trechoEmIngles}</p>
      ) : null}
    </>
  );
}

function Fontes({ nota, contexto }: { nota: NotaLida; contexto: "tema" | "estudo" }) {
  const n = nota.citacoes.length;
  return (
    <div data-slot="nota-fontes" className="flex flex-col gap-4">
      <p className="text-label text-ink-muted">
        <Algarismos>{n === 1 ? TEXTOS_DA_NOTA.fonte : `Fontes (${n})`}</Algarismos>
      </p>
      {nota.citacoes.map((c, i) => (
        <div
          key={`${c.ordem}-${c.localizador}`}
          data-slot="nota-citacao"
          data-alvo={c.alvo}
          className={`flex flex-col gap-2 ${i > 0 ? "border-t border-rule pt-4" : ""}`}
        >
          <p>
            <SeloNivel nivel={c.nivel} className="whitespace-normal" />
          </p>
          <p className={`text-ui font-semibold ${QUEBRA}`}>
            {c.alvo === "passagem" ? (
              c.nomeDaFonte
            ) : (
              <>
                {c.fonte?.autor ? `${c.fonte.autor}, ` : ""}
                <em>{c.nomeDaFonte}</em>
              </>
            )}
            {c.localizador ? `, ${c.localizador}` : ""}
          </p>
          <Trecho citacao={c} tipo={nota.tipo} />
        </div>
      ))}
      {contexto === "tema" ? (
        <p className="text-meta text-ink-muted">{TEXTOS_DA_NOTA.acervoPedeConta}</p>
      ) : null}
    </div>
  );
}

function Grau({ nota }: { nota: NotaLida }) {
  return (
    <div className="flex flex-col gap-1">
      <p data-slot="grau-da-nota" className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-label text-ink-muted">{TEXTOS_DA_NOTA.grauDeCerteza}</span>
        <SeloGrau grau={nota.grau} ia />
      </p>
      <p className="text-meta text-ink-muted">
        {nota.tipo === "variante" ? TEXTOS_DA_NOTA.grauDaVariante : TEXTOS_DA_NOTA.grauDaPalavra}
      </p>
    </div>
  );
}

function MarcaDeIa() {
  return (
    <p data-slot="marca-de-ia-da-nota" className={`${CLASSE_DO_CHIP} max-w-full ${QUEBRA}`}>
      {ROTULO_DA_NOTA}
    </p>
  );
}

function LinhaDoTestemunho({ t }: { t: Testemunho }) {
  const estado = t.leitura === "outra" && t.detalhe ? t.detalhe : ESTADO_DO_TESTEMUNHO[t.leitura];
  const observacao = t.leitura === "outra" ? null : t.detalhe;
  const data =
    t.datacao === null
      ? null
      : t.datacao.toLowerCase().includes(TEXTOS_DA_NOTA.estimativa)
        ? t.datacao
        : `${t.datacao}, ${TEXTOS_DA_NOTA.estimativa}`;
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span className="text-ui font-semibold">{t.nome}</span>
      <span className="text-meta text-ink-muted">
        (<Algarismos>{t.sigla}</Algarismos>)
      </span>
      <span data-slot="estado-do-testemunho" className="text-ui">
        {estado}
      </span>
      {observacao ? (
        <span className={`text-meta basis-full text-ink-muted ${QUEBRA}`}>{observacao}</span>
      ) : null}
      {data ? <span className="text-meta basis-full text-ink-muted">{data}</span> : null}
    </li>
  );
}

function CorpoDaPalavra({ nota, contexto }: { nota: NotaLida; contexto: "tema" | "estudo" }) {
  const palavra = nota.palavra;
  const naBiblia = nota.citacoes.find((c) => c.alvo === "passagem" && c.trecho)?.trecho ?? null;
  return (
    <>
      {palavra ? (
        <p data-slot="nota-termo" className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span lang="grc" translate="no" className={`grego text-leitura ${QUEBRA}`}>
            {palavra.termo}
          </span>
          <span lang="grc-Latn" translate="no" className="text-meta text-ink-muted">
            {palavra.transliteracao}
          </span>
        </p>
      ) : null}
      {naBiblia ? (
        <p className="text-meta text-ink-muted">
          {TEXTOS_DA_NOTA.naBibliaLivre}
          <span lang="pt-BR" className="text-ui font-semibold">
            {naBiblia}
          </span>
        </p>
      ) : null}
      {palavra?.eco ? (
        <p className="text-meta text-ink-muted">
          {`Eco em ${palavra.eco.lingua === "he" ? "hebraico" : "aramaico"}: ${palavra.eco.transliteracao}, ${palavra.eco.glosa}`}
        </p>
      ) : null}
      <p lang="pt-BR" className={`text-leitura max-w-[calc(25.5*var(--text-leitura))] ${QUEBRA}`}>
        {nota.texto}
      </p>
      <Fontes nota={nota} contexto={contexto} />
      <Grau nota={nota} />
      <MarcaDeIa />
    </>
  );
}

function CorpoDaVariante({ nota, contexto }: { nota: NotaLida; contexto: "tema" | "estudo" }) {
  const comparacao = `#comparacao-${nota.inicio}`;
  return (
    <>
      <div className="flex flex-col gap-2">
        <p className="text-label text-ink-muted">{TEXTOS_DA_NOTA.oQueMuda}</p>
        <p lang="pt-BR" className={`text-leitura max-w-[calc(25.5*var(--text-leitura))] ${QUEBRA}`}>
          {nota.resumo}
        </p>
        {contexto === "tema" ? (
          <a
            href={comparacao}
            className="text-ui inline-flex min-h-11 items-center underline underline-offset-[3px]"
          >
            {TEXTOS_DA_NOTA.verAsEdicoes}
          </a>
        ) : (
          <Link
            href={`${CAMINHO_DO_TEMA}${comparacao}`}
            className="text-ui inline-flex min-h-11 items-center underline underline-offset-[3px]"
          >
            {TEXTOS_DA_NOTA.verAsEdicoesNoTema}
          </Link>
        )}
      </div>
      {nota.testemunhos.length > 0 ? (
        <div className="flex flex-col gap-2">
          <p className="text-label text-ink-muted">{TEXTOS_DA_NOTA.oQueCadaTestemunhoTraz}</p>
          <ul data-slot="testemunhos" className="flex flex-col gap-3">
            {nota.testemunhos.map((t) => (
              <LinhaDoTestemunho key={t.sigla} t={t} />
            ))}
          </ul>
        </div>
      ) : null}
      <p lang="pt-BR" className={`text-leitura max-w-[calc(25.5*var(--text-leitura))] ${QUEBRA}`}>
        {nota.texto}
      </p>
      <Fontes nota={nota} contexto={contexto} />
      {nota.testemunhos.length > 0 ? (
        <p className="text-meta text-ink-muted">{fraseDeLimite(nota.testemunhos)}</p>
      ) : null}
      <Grau nota={nota} />
      <MarcaDeIa />
    </>
  );
}

/**
 * Uma nota, recolhida por padrão. `contexto` decide só o destino do link da comparação (âncora na página do Tema,
 * rota do Tema a partir do Estudo). `abertaDeInicio` serve ao teste e a quem já chega com a nota aberta; a âncora
 * `#nota-{id}` na URL também abre a nota e leva o foco ao botão dela.
 */
export function Nota({
  nota,
  contexto = "tema",
  abertaDeInicio = false,
}: {
  nota: NotaLida;
  contexto?: "tema" | "estudo";
  abertaDeInicio?: boolean;
}) {
  const [aberta, setAberta] = useState(abertaDeInicio);
  const gatilho = useRef<HTMLButtonElement>(null);
  const idDaNota = `nota-${nota.id}`;

  useEffect(() => {
    function aoMudarDeAncora() {
      if (window.location.hash !== `#${idDaNota}`) return;
      setAberta(true);
      gatilho.current?.focus();
    }
    aoMudarDeAncora();
    window.addEventListener("hashchange", aoMudarDeAncora);
    return () => window.removeEventListener("hashchange", aoMudarDeAncora);
  }, [idDaNota]);

  return (
    <li
      data-slot="nota"
      data-tipo={nota.tipo}
      id={idDaNota}
      className="scroll-mt-6 border-t border-rule"
    >
      <Collapsible open={aberta} onOpenChange={setAberta}>
        <h3>
          <CollapsibleTrigger asChild>
            <button
              ref={gatilho}
              type="button"
              data-slot="nota-gatilho"
              className="group flex min-h-11 w-full items-start gap-3 rounded-sm py-4 text-left text-ink hover:bg-paper-soft"
            >
              <span className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="text-label text-ink-muted">
                  <Algarismos>{nota.referencia}</Algarismos>
                  <span aria-hidden="true"> · </span>
                  <span className="sr-only">, </span>
                  {ROTULO_DO_TIPO[nota.tipo]}
                </span>
                <span className={`text-leitura ${QUEBRA}`}>{nota.resumo}</span>
                <ChipPropostaPorIa />
              </span>
              <ChevronDown
                aria-hidden="true"
                strokeWidth={1.5}
                className="mt-1 size-5 shrink-0 transition-transform group-data-[state=open]:rotate-180"
              />
            </button>
          </CollapsibleTrigger>
        </h3>
        <CollapsibleContent data-slot="nota-conteudo" className="flex flex-col gap-4 pb-4">
          {nota.tipo === "palavra" ? (
            <CorpoDaPalavra nota={nota} contexto={contexto} />
          ) : (
            <CorpoDaVariante nota={nota} contexto={contexto} />
          )}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}
