"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { EmptyState } from "@/components/estado/empty-state";
import { StatusMessage } from "@/components/estado/status-message";
import { ResultadoPorPassagem } from "@/components/mapa/resultado-por-passagem";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TERMO_DA_BUSCA_MAX } from "@/modules/acervo/busca-limites";
import { buscarNoMapaAction } from "@/modules/mapa/acoes-busca";
import type { PassagemDaBusca } from "@/modules/mapa/busca";
import { BUSCA, RESULTADO } from "@/modules/mapa/textos";

// Busca do Mapa (UI-SPEC tela 2, MAPA-01, MAPA-02, D-19, T-03-55). A busca é um formulário que chega ao servidor por
// POST (a Server Action `buscarNoMapaAction`): o termo viaja no corpo da requisição e NUNCA na URL, porque a URL aparece
// nos registros da hospedagem (PRIV-04) e o que alguém procura nos evangelhos pode revelar crença. Por isso o resultado
// não tem endereço próprio, e a tela oferece "Limpar busca". `method="post"` no formulário é o cinto: se o navegador o
// enviar antes de a página hidratar, o termo ainda não vai para a URL (e o botão fica desabilitado até lá).
//
// O resultado anterior fica na tela enquanto a nova busca roda; a resposta de uma geração que já passou é descartada.
// O agrupamento pelo grego e o "Explorar" são do plano 03-39: esta tela mostra o resultado por Passagem.

type Visao = {
  termo: string;
  somenteFalas: boolean;
  passagens: PassagemDaBusca[];
  totalVersiculos: number;
  totalPassagens: number;
  restante: number;
  proximo: number | null;
};
type Aviso = "falha" | "offline" | null;

// "Erro." já vem na moldura da StatusMessage; o texto do contrato a traz inteira e aqui entra sem a palavra.
const TEXTO_DO_ERRO = RESULTADO.erro.replace(/^Erro\.\s*/, "");

export function FormularioBuscaMapa() {
  const [campo, setCampo] = useState("");
  const [somenteFalas, setSomenteFalas] = useState(false);
  const [visao, setVisao] = useState<Visao | null>(null);
  const [aviso, setAviso] = useState<Aviso>(null);
  const [campoVazio, setCampoVazio] = useState(false);
  const [buscando, setBuscando] = useState(false);
  const [carregandoMais, setCarregandoMais] = useState(false);
  // O botão só vale depois de a página hidratar: enviado antes, o formulário faz um POST nativo que ninguém trata e a
  // busca se perde sem aviso. Desabilitado, nem o clique nem o Enter enviam.
  const [pronto, setPronto] = useState(false);
  useEffect(() => setPronto(true), []);
  const entrada = useRef<HTMLInputElement>(null);
  // Muda a cada busca e a cada "Limpar busca": a resposta de um pedido de uma geração que já passou não muda a tela.
  const geracao = useRef(0);
  // A última busca PEDIDA (o termo já limpo e o filtro), mesmo sem resposta ou com falha: trocar o filtro repete ESTA.
  const pedida = useRef<{ termo: string; somenteFalas: boolean } | null>(null);
  // O que "Tentar de novo" repete: a tentativa que falhou (a primeira página ou "Mostrar mais"), não a que está na tela.
  const repetir = useRef<(() => void) | null>(null);

  const semConexao = () => typeof navigator !== "undefined" && !navigator.onLine;

  async function chamar(termo: string, falas: boolean, deslocamento: number) {
    const dados = new FormData();
    dados.set("termo", termo);
    if (falas) dados.set("somenteFalas", "on");
    if (deslocamento > 0) dados.set("deslocamento", String(deslocamento));
    try {
      return await buscarNoMapaAction(dados);
    } catch {
      // A chamada nem chegou ao servidor.
      return null;
    }
  }

  function buscar(termoBruto: string, falas: boolean) {
    const termo = termoBruto.trim();
    // Toda chamada abre uma geração nova: a resposta de qualquer pedido anterior, ainda em voo, deixa de valer.
    geracao.current += 1;
    const nascida = geracao.current;
    setBuscando(false);
    setCarregandoMais(false);
    if (termo === "") {
      pedida.current = null;
      repetir.current = null;
      setVisao(null);
      setAviso(null);
      setCampoVazio(true);
      entrada.current?.focus();
      return;
    }
    setCampoVazio(false);
    pedida.current = { termo, somenteFalas: falas };
    repetir.current = () => buscar(termo, falas);
    if (semConexao()) {
      setAviso("offline");
      return;
    }
    setBuscando(true);
    void (async () => {
      const r = await chamar(termo, falas, 0);
      if (nascida !== geracao.current) return;
      setBuscando(false);
      if (!r) {
        setAviso(semConexao() ? "offline" : "falha");
        return;
      }
      if (!r.ok) {
        // O servidor também recusa o termo vazio; qualquer outra recusa é falha.
        if (r.erro === "termo_vazio") {
          setCampoVazio(true);
          entrada.current?.focus();
        } else {
          setAviso("falha");
        }
        return;
      }
      setAviso(null);
      setVisao({
        termo: r.termo,
        somenteFalas: r.somenteFalas,
        passagens: r.passagens,
        totalVersiculos: r.totalVersiculos,
        totalPassagens: r.totalPassagens,
        restante: r.restante,
        proximo: r.proximo,
      });
    })();
  }

  function carregarMais(termo: string, falas: boolean, proximo: number) {
    // Com uma busca nova em voo, a página seguinte é a do resultado ANTERIOR: pedi-la acrescentaria linhas do filtro
    // antigo ao resultado novo (achado do Codex, plano 03-38). O botão também fica desabilitado nesse intervalo.
    if (buscando) return;
    repetir.current = () => carregarMais(termo, falas, proximo);
    if (semConexao()) {
      setAviso("offline");
      return;
    }
    const nascida = geracao.current;
    setCarregandoMais(true);
    void (async () => {
      const r = await chamar(termo, falas, proximo);
      if (nascida !== geracao.current) return;
      setCarregandoMais(false);
      if (!r?.ok) {
        setAviso(r === null && semConexao() ? "offline" : "falha");
        return;
      }
      setAviso(null);
      setVisao((atual) => {
        // A busca mudou enquanto esta página vinha: não mistura resultados de termos ou de filtros diferentes.
        if (
          !atual ||
          atual.termo !== termo ||
          atual.somenteFalas !== falas ||
          atual.proximo !== proximo
        ) {
          return atual;
        }
        return {
          ...atual,
          passagens: [...atual.passagens, ...r.passagens],
          totalVersiculos: r.totalVersiculos,
          totalPassagens: r.totalPassagens,
          restante: r.restante,
          proximo: r.proximo,
        };
      });
    })();
  }

  // Foco no campo ao abrir.
  useEffect(() => {
    entrada.current?.focus();
  }, []);

  function enviar(evento: FormEvent<HTMLFormElement>) {
    evento.preventDefault();
    if (!pronto || buscando) return;
    buscar(campo, somenteFalas);
  }

  function trocarFiltro(marcado: boolean) {
    setSomenteFalas(marcado);
    // Com uma busca pedida, o filtro vale já: um filtro que só valesse no próximo envio pareceria quebrado.
    if (pedida.current) buscar(pedida.current.termo, marcado);
  }

  function limpar() {
    geracao.current += 1;
    pedida.current = null;
    repetir.current = null;
    setBuscando(false);
    setCarregandoMais(false);
    setCampo("");
    setCampoVazio(false);
    setVisao(null);
    setAviso(null);
    entrada.current?.focus();
  }

  function mostrarTodos() {
    setSomenteFalas(false);
    if (pedida.current) buscar(pedida.current.termo, false);
  }

  const bloqueado = buscando || !pronto;

  return (
    <div className="flex flex-col gap-6">
      <search>
        <form method="post" onSubmit={enviar} className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <label htmlFor="mapa-termo" className="text-label">
              {BUSCA.campo}
            </label>
            <Input
              ref={entrada}
              id="mapa-termo"
              type="search"
              name="termo"
              value={campo}
              onChange={(e) => {
                setCampo(e.target.value);
                if (campoVazio) setCampoVazio(false);
              }}
              maxLength={TERMO_DA_BUSCA_MAX}
              autoComplete="off"
              enterKeyHint="search"
              aria-invalid={campoVazio || undefined}
              aria-describedby={campoVazio ? "mapa-ajuda mapa-termo-erro" : "mapa-ajuda"}
            />
            <p id="mapa-ajuda" className="text-meta text-ink-muted">
              {BUSCA.ajudaDoCampo}
            </p>
            {campoVazio ? (
              <div id="mapa-termo-erro">
                <FieldError>{RESULTADO.termoVazio}</FieldError>
              </div>
            ) : null}
          </div>

          <div className="flex flex-col gap-1">
            {/* A caixa tem 44 px e o texto, ao lado, também leva o clique (mesma altura). */}
            <div className="flex w-fit items-center gap-1">
              <Checkbox
                id="mapa-so-falas"
                checked={somenteFalas}
                onCheckedChange={(v) => trocarFiltro(v === true)}
                aria-describedby="mapa-aviso-da-caixa"
              />
              <label htmlFor="mapa-so-falas" className="text-ui flex min-h-11 items-center">
                {BUSCA.caixa}
              </label>
            </div>
            <p id="mapa-aviso-da-caixa" className="text-meta text-ink-muted">
              {BUSCA.avisoDaCaixa}
            </p>
          </div>

          <Button
            type="submit"
            variant="primary"
            className="w-full sm:w-fit"
            aria-busy={buscando}
            aria-disabled={bloqueado || undefined}
            disabled={bloqueado}
          >
            {buscando ? BUSCA.botaoBuscando : BUSCA.botaoBuscar}
          </Button>
        </form>
      </search>

      {aviso === "offline" ? <StatusMessage tipo="aviso">{RESULTADO.offline}</StatusMessage> : null}
      {aviso === "falha" ? (
        <StatusMessage
          tipo="erro"
          acao={
            <Button variant="secondary" onClick={() => repetir.current?.()}>
              {RESULTADO.erroAcao}
            </Button>
          }
        >
          {TEXTO_DO_ERRO}
        </StatusMessage>
      ) : null}

      {visao ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <p role="status" aria-live="polite" className="text-ui [overflow-wrap:anywhere]">
            {RESULTADO.contagem(visao.totalVersiculos, visao.totalPassagens, visao.termo)}
          </p>
          <Button variant="secondary" onClick={limpar}>
            {BUSCA.botaoLimpar}
          </Button>
        </div>
      ) : null}

      {visao?.somenteFalas && visao.passagens.length > 0 ? (
        <StatusMessage tipo="informacao">{RESULTADO.avisoDoFiltro}</StatusMessage>
      ) : null}

      {visao && visao.passagens.length > 0 ? (
        <>
          <ResultadoPorPassagem passagens={visao.passagens} />
          {visao.proximo !== null ? (
            <div className="flex flex-col items-start gap-2">
              <Button
                variant="secondary"
                onClick={() => carregarMais(visao.termo, visao.somenteFalas, visao.proximo ?? 0)}
                disabled={carregandoMais || buscando}
                aria-busy={carregandoMais}
              >
                {carregandoMais ? BUSCA.botaoBuscando : BUSCA.botaoMostrarMais}
              </Button>
              <p className="text-meta text-ink-muted">
                {visao.restante === 1 ? "Resta 1 Passagem." : `Restam ${visao.restante} Passagens.`}
              </p>
            </div>
          ) : null}
        </>
      ) : null}

      {visao && visao.passagens.length === 0 && visao.somenteFalas ? (
        <EmptyState
          titulo={RESULTADO.semFalas}
          descricao={RESULTADO.semFalasDescricao}
          acao={
            <Button variant="secondary" onClick={mostrarTodos}>
              {RESULTADO.semFalasAcao}
            </Button>
          }
        />
      ) : null}
      {visao && visao.passagens.length === 0 && !visao.somenteFalas ? (
        <EmptyState
          titulo={RESULTADO.semResultado}
          descricao={RESULTADO.semResultadoDescricao}
          acao={
            <Button variant="secondary" onClick={limpar}>
              {RESULTADO.semResultadoAcao}
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
