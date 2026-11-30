"use client";

import { Check } from "lucide-react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { useEffect, useId, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FILA } from "@/modules/mapa/textos";

// A escolha de Tema da correção (plano 03-47; MAPA-09, D-06; UI-SPEC tela 7, "Corrigir"): o campo "Buscar Tema" filtra em memória
// o vocabulário fechado (60 a 100 Temas), e o `radio-group` "Novo Tema" mostra no máximo oito opções por vez, cada uma um botão de
// 44 px. Quando os dois modelos discordaram, as duas propostas vêm no topo como atalho. SEM lista suspensa e SEM caixa de combinação (proibidas
// pelo UI-SPEC). O vocabulário vem do servidor (lido do `temas-vocabulario.yaml` na renderização do item); o cliente não busca nada.
// Nome de Tema é dado não confiável: sempre texto do React.

/** O que o formulário precisa de cada Tema do vocabulário: o id que o banco confere e o nome em português. */
export type TemaDoVocabulario = { id: string; nome: string };

export const LIMITE_DE_TEMAS = 8;

const ROTULO_DO_PROPOSTO = "Proposto por um modelo";
const ROTULO_DA_ESCOLHA = "Novo Tema";

function normalizar(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
}

export type TemasFiltrados = {
  /** No máximo `LIMITE_DE_TEMAS`, os propostos primeiro. */
  opcoes: TemaDoVocabulario[];
  /** Quantos Temas casam com o filtro, antes do corte nas oito opções. */
  total: number;
  /** Os ids propostos que existem no vocabulário (só eles são marcados). */
  propostos: Set<string>;
  /** A frase do contrato quando o filtro esvazia; `null` com opções. */
  vazio: string | null;
};

/**
 * O filtro sem acento e sem caixa sobre o nome. Os `propostos` (ids) vão ao topo, na ordem em que vieram, e o filtro vale também
 * para eles; o resto segue a ordem do vocabulário. Nunca mais que oito.
 */
export function filtrarTemas(
  vocabulario: readonly TemaDoVocabulario[],
  texto: string,
  propostos: readonly string[],
): TemasFiltrados {
  const busca = normalizar(texto);
  const porId = new Map(vocabulario.map((t) => [t.id, t]));
  const idsPropostos = new Set<string>();
  for (const id of propostos) if (porId.has(id)) idsPropostos.add(id);
  const casa = (t: TemaDoVocabulario) => busca === "" || normalizar(t.nome).includes(busca);

  const noTopo: TemaDoVocabulario[] = [];
  for (const id of idsPropostos) {
    const tema = porId.get(id);
    if (tema && casa(tema)) noTopo.push(tema);
  }
  const resto = vocabulario.filter((t) => !idsPropostos.has(t.id) && casa(t));
  const todos = [...noTopo, ...resto];
  return {
    opcoes: todos.slice(0, LIMITE_DE_TEMAS),
    total: todos.length,
    propostos: idsPropostos,
    vazio: todos.length === 0 ? FILA.correcao.nenhumEncontrado(texto.trim()) : null,
  };
}

function contagem(f: TemasFiltrados): string {
  if (f.vazio) return f.vazio;
  if (f.opcoes.length < f.total) return `${f.opcoes.length} de ${f.total} Temas`;
  return f.total === 1 ? "1 Tema" : `${f.total} Temas`;
}

type Props = {
  vocabulario: readonly TemaDoVocabulario[];
  /** Ids dos Temas que os dois modelos propuseram, quando discordaram. */
  propostos: readonly string[];
  /** O id escolhido, ou "" sem escolha. */
  valor: string;
  aoEscolher: (id: string) => void;
  /** O Tema que a ligação já tem: não é oferecido como destino (o banco recusaria "o alvo já é o atual"). */
  excluir?: string;
  desabilitado?: boolean;
  /** O formulário acabou de abrir: o foco vai ao campo de busca. */
  focoInicial?: boolean;
};

export function EscolhaDeTema({
  vocabulario,
  propostos,
  valor,
  aoEscolher,
  excluir,
  desabilitado = false,
  focoInicial = false,
}: Props) {
  const idBusca = useId();
  const idLegenda = useId();
  const [texto, setTexto] = useState("");
  const campo = useRef<HTMLInputElement>(null);
  const oferecidos = excluir ? vocabulario.filter((t) => t.id !== excluir) : vocabulario;
  const filtrados = filtrarTemas(oferecidos, texto, propostos);

  useEffect(() => {
    if (focoInicial) campo.current?.focus();
  }, [focoInicial]);

  function aoDigitar(novo: string) {
    setTexto(novo);
    // A escolha que o filtro tirou da lista deixa de valer: nunca se salva um Tema que a pessoa não está vendo.
    if (
      valor !== "" &&
      !filtrarTemas(oferecidos, novo, propostos).opcoes.some((t) => t.id === valor)
    ) {
      aoEscolher("");
    }
  }

  return (
    <div className="flex flex-col gap-3" data-slot="escolha-de-tema">
      <div className="flex flex-col gap-2">
        <Label htmlFor={idBusca}>{FILA.correcao.buscarTema}</Label>
        <Input
          id={idBusca}
          ref={campo}
          type="text"
          autoComplete="off"
          value={texto}
          disabled={desabilitado}
          onChange={(e) => aoDigitar(e.target.value)}
        />
      </div>
      <p
        role="status"
        className="text-meta text-ink-muted [overflow-wrap:anywhere]"
        data-slot="contagem-de-temas"
      >
        {contagem(filtrados)}
      </p>
      {filtrados.opcoes.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h4 id={idLegenda} className="text-label text-ink-muted">
            {ROTULO_DA_ESCOLHA}
          </h4>
          <RadioGroupPrimitive.Root
            aria-labelledby={idLegenda}
            value={valor}
            onValueChange={aoEscolher}
            disabled={desabilitado}
            orientation="vertical"
            data-slot="radio-group"
            className="flex flex-col gap-2"
          >
            {filtrados.opcoes.map((t) => {
              const ativo = valor === t.id;
              const proposto = filtrados.propostos.has(t.id);
              return (
                <RadioGroupPrimitive.Item
                  key={t.id}
                  value={t.id}
                  data-slot="tema-opcao"
                  data-tema={t.id}
                  data-proposto={proposto ? "true" : undefined}
                  className={`text-ui flex min-h-11 w-full cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-sm bg-paper-soft px-3 py-2 text-left text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 ${
                    ativo ? "border-2 border-ink" : "border border-rule-strong"
                  }`}
                >
                  {ativo ? (
                    <Check aria-hidden="true" strokeWidth={2} className="size-4 shrink-0" />
                  ) : null}
                  <span className="[overflow-wrap:anywhere]">{t.nome}</span>
                  {proposto ? (
                    <span className="text-meta text-ink-muted">{ROTULO_DO_PROPOSTO}</span>
                  ) : null}
                </RadioGroupPrimitive.Item>
              );
            })}
          </RadioGroupPrimitive.Root>
        </div>
      ) : null}
    </div>
  );
}
