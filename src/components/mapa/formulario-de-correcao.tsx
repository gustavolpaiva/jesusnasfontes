"use client";

import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { EscolhaDeTema, type TemaDoVocabulario } from "@/components/mapa/escolha-de-tema";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { lerPassagemDeDestino } from "@/modules/mapa/erros-da-revisao";
import { FILA } from "@/modules/mapa/textos";

// O formulário de correção, no próprio item da fila (plano 03-47; MAPA-09, D-06; UI-SPEC tela 7, "Corrigir"): não é diálogo.
// Em Ligação de Tema, o `EscolhaDeTema`; em Ligação de Passagem paralela, o campo "Passagem de destino", validado pelo MESMO
// interpretador de referências do produto (`lerPassagemDeDestino`). "Salvar correção" é o único botão primário da tela enquanto o
// formulário está aberto; "Cancelar correção" é ghost. Quem escreve é o `AcoesDaRevisao`, que é dona da trava de uma escrita por
// vez: este componente só valida, monta o alvo novo e chama `aoSalvar`. O servidor valida de novo (o navegador não é confiável).

/** O corpo `novoAlvo` que a ação de corrigir espera. */
export type NovoAlvoDaCorrecao = { b_id: string } | { b_inicio: number; b_fim: number };

type Props = {
  tipo: "tema" | "paralela";
  vocabulario: readonly TemaDoVocabulario[];
  propostos: readonly string[];
  /** O Tema que a ligação já tem (não é oferecido como destino). */
  temaAtual?: string;
  /** Há uma escrita no ar em algum lugar da lista: o botão fica `aria-disabled` e recusa o clique. */
  ocupado: boolean;
  /** É ESTE formulário que está salvando. */
  salvando: boolean;
  aoSalvar: (alvo: NovoAlvoDaCorrecao) => void;
  aoCancelar: () => void;
};

export function FormularioDeCorrecao({
  tipo,
  vocabulario,
  propostos,
  temaAtual,
  ocupado,
  salvando,
  aoSalvar,
  aoCancelar,
}: Props) {
  const idPassagem = useId();
  const idDica = useId();
  const idErro = useId();
  const [tema, setTema] = useState("");
  const [passagem, setPassagem] = useState("");
  const [erroDePassagem, setErroDePassagem] = useState<string | null>(null);
  const campoDaPassagem = useRef<HTMLInputElement>(null);

  // O formulário acabou de abrir: o foco vai ao primeiro campo (o de Tema o faz sozinho com `focoInicial`).
  useEffect(() => {
    if (tipo === "paralela") campoDaPassagem.current?.focus();
  }, [tipo]);

  const semEscolha = tipo === "tema" && tema === "";

  function salvar(evento?: FormEvent) {
    evento?.preventDefault();
    if (ocupado || semEscolha) return;
    if (tipo === "tema") {
      aoSalvar({ b_id: tema });
      return;
    }
    const lida = lerPassagemDeDestino(passagem);
    if (!lida.ok) {
      setErroDePassagem(lida.erro);
      campoDaPassagem.current?.focus();
      return;
    }
    setErroDePassagem(null);
    aoSalvar({ b_inicio: lida.inicio, b_fim: lida.fim });
  }

  return (
    <form
      onSubmit={salvar}
      noValidate
      aria-label={FILA.acoes.corrigir}
      data-slot="formulario-de-correcao"
      data-tipo={tipo}
      className="flex flex-col gap-4 border-t border-border pt-4"
    >
      {tipo === "tema" ? (
        <EscolhaDeTema
          vocabulario={vocabulario}
          propostos={propostos}
          valor={tema}
          aoEscolher={setTema}
          excluir={temaAtual}
          desabilitado={salvando}
          focoInicial
        />
      ) : (
        <div className="flex flex-col gap-2" data-slot="campo-da-passagem">
          <Label htmlFor={idPassagem}>{FILA.correcao.passagemDeDestino}</Label>
          <Input
            id={idPassagem}
            ref={campoDaPassagem}
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={passagem}
            disabled={salvando}
            aria-invalid={erroDePassagem ? true : undefined}
            aria-describedby={erroDePassagem ? idErro : idDica}
            onChange={(e) => {
              setPassagem(e.target.value);
              setErroDePassagem(null);
            }}
          />
          {erroDePassagem ? (
            <div id={idErro}>
              <FieldError>{erroDePassagem}</FieldError>
            </div>
          ) : (
            <FieldDescription id={idDica}>{FILA.correcao.dicaDePassagem}</FieldDescription>
          )}
        </div>
      )}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <Button
          type="submit"
          variant="primary"
          data-slot="salvar-correcao"
          aria-disabled={ocupado || semEscolha || undefined}
          aria-busy={salvando || undefined}
        >
          {FILA.acoes.salvarCorrecao}
        </Button>
        <Button
          type="button"
          variant="ghost"
          data-slot="cancelar-correcao"
          aria-disabled={salvando || undefined}
          onClick={() => {
            if (!salvando) aoCancelar();
          }}
        >
          {FILA.acoes.cancelarCorrecao}
        </Button>
      </div>
    </form>
  );
}
