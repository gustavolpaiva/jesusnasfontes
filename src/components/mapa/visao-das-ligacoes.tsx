"use client";

import { LocateFixed, ZoomIn, ZoomOut } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { StatusMessage } from "@/components/estado/status-message";
import { AlternarVisao, type Visao } from "@/components/mapa/alternar-visao";
import { CarregarDesenho } from "@/components/mapa/carregar-desenho";
import { DetalheDoNo } from "@/components/mapa/detalhe-do-no";
import { ListaDosNos } from "@/components/mapa/lista-dos-nos";
import type { MaosDoDesenho } from "@/components/mapa/mapa-canvas";
import { Button } from "@/components/ui/button";
import { type DadosDoDesenho, montarDadosDoDesenho } from "@/modules/mapa/dados-do-desenho";
import { limiteDoDesenho } from "@/modules/mapa/entorno";
import { calcularLayout } from "@/modules/mapa/layout-concentrico";
import type { CentroDaVisao, NoDaVisao } from "@/modules/mapa/nos-da-visao";
import { LEGENDA_DO_DESENHO } from "@/modules/mapa/rotulos";
import { DESENHO } from "@/modules/mapa/textos";
import { type MotivoDaFalha, suportaWebgl2 } from "@/modules/mapa/webgl";

// A visão das ligações de uma tela (plano 03-44; MAPA-06, MAPA-07, D-21, D-22; 03-UI-SPEC §6): a LISTA é
// a visão padrão em qualquer largura e está sempre à vista; "Ver desenho" monta o desenho só ao ser
// acionado (nenhum byte do Sigma vai antes disso), sem mudar a URL nem a rolagem. O servidor entrega os
// vizinhos já em ordem de prioridade e cortados em 40; aqui o corte final é pela largura da tela (24
// abaixo de 768 px, 40 daí em diante), o layout é calculado UMA vez ao abrir e o desenho recebe só esse
// corte. Toda falha (sem WebGL2, pedaço que não carrega, erro no construtor, contexto perdido, sem
// conexão) volta para a lista com o aviso do UI-SPEC: nunca tela vazia, e o desenho nunca é o único
// lugar de uma informação.

/** A falha que a tela mostra: as quatro do desenho mais a falta de conexão ao abrir. */
type Falha = MotivoDaFalha | "offline";

/** O erro de conexão global da Fase 1 (o mesmo texto da fila de revisão). */
const SEM_CONEXAO = "Sem conexão. Tente de novo quando a conexão voltar.";

/** A quebra de largura da TELA (UI-SPEC §6.4): daí em diante o quadro é o de 576 px e o corte é o de 40. */
const LARGURA_DA_QUEBRA_PX = 768;
const ESPERA_DO_REDIMENSIONAMENTO_MS = 150;
/** O quadro do layout em tela larga: as dimensões de referência de 704 × 576 px (03-34). */
const QUADRO_LARGO = { larguraPx: 704, alturaPx: 576 } as const;
const ALTURA_DO_QUADRO_ESTREITO_PX = 448;

type Desenhado = { dados: DadosDoDesenho; mostrados: NoDaVisao[] };

function avisoDaFalha(falha: Falha): string {
  switch (falha) {
    case "sem-webgl2":
    case "erro":
      return DESENHO.semWebGl;
    case "falha-de-carga":
      return DESENHO.falhaDeCarga;
    case "contexto-perdido":
      return DESENHO.contextoPerdido;
    case "offline":
      return SEM_CONEXAO;
  }
}

function acaoDaFalha(falha: Falha): string | null {
  if (falha === "falha-de-carga") return DESENHO.falhaDeCargaAcao;
  if (falha === "contexto-perdido") return DESENHO.contextoPerdidoAcao;
  return null;
}

/** A amostra de traço da legenda: decorativa (`aria-hidden`); quem informa é o texto. */
function AmostraDeTraco() {
  return (
    <svg
      aria-hidden="true"
      width="56"
      height="20"
      viewBox="0 0 56 20"
      className="shrink-0 text-ink"
      fill="none"
    >
      <line x1="0" y1="5" x2="56" y2="5" stroke="currentColor" strokeWidth="2" />
      <line
        x1="0"
        y1="15"
        x2="56"
        y2="15"
        stroke="currentColor"
        strokeWidth="2"
        strokeDasharray="8 6"
      />
    </svg>
  );
}

export function VisaoDasLigacoes({
  centro,
  nos,
  nivelDoTitulo,
  children,
}: {
  centro: CentroDaVisao;
  /** Os vizinhos em ordem de prioridade, distintos e cortados em 40 pelo servidor. */
  nos: readonly NoDaVisao[];
  /** O nível do título dos grupos da lista dos nós (2 sem `h2` antes, 3 abaixo do `h2` do painel). */
  nivelDoTitulo: 2 | 3;
  /** A visão em lista (a que o servidor renderiza): fica à vista até alguém pedir o desenho. */
  children: ReactNode;
}) {
  const [visao, setVisao] = useState<Visao>("lista");
  const [anuncio, setAnuncio] = useState("");
  const [desenhado, setDesenhado] = useState<Desenhado | null>(null);
  const [selecionadoId, setSelecionadoId] = useState<string | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [semWebgl, setSemWebgl] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const raiz = useRef<HTMLDivElement>(null);
  const maos = useRef<MaosDoDesenho>(null);
  /** A largura da tela em que o desenho aberto foi calculado; largura nova = layout velho (a altura sozinha não conta). */
  const larguraDoDesenho = useRef<number | null>(null);

  /** Volta para a lista com o motivo; sem WebGL2 (ou erro de montagem) o botão fica `aria-disabled`. */
  function cairParaALista(motivo: Falha) {
    setVisao("lista");
    setDesenhado(null);
    setSelecionadoId(null);
    setFalha(motivo);
    if (motivo === "sem-webgl2" || motivo === "erro") setSemWebgl(true);
  }

  /** O pedaço do Sigma não veio: sem conexão é um aviso, com conexão é "Tentar de novo". */
  function aoFalhar(motivo: MotivoDaFalha) {
    const offline = motivo === "falha-de-carga" && !window.navigator.onLine;
    cairParaALista(offline ? "offline" : motivo);
  }

  /** Calcula o layout uma vez, no corte da largura da tela, e monta o desenho. Devolve se abriu. */
  function abrirODesenho(): boolean {
    // O aparelho sem WebGL2 nem tenta carregar o pedaço do Sigma.
    if (!suportaWebgl2(document)) {
      cairParaALista("sem-webgl2");
      return false;
    }
    const tela = window.innerWidth;
    const largo = tela >= LARGURA_DA_QUEBRA_PX;
    larguraDoDesenho.current = tela;
    const quadro = raiz.current?.clientWidth ?? tela;
    const corte = nos.slice(0, limiteDoDesenho(tela));
    // O layout só distingue "pequeno" e "grande" pela largura do quadro (quebra em 704 px, medida para
    // uma coluna ampla). A UI-SPEC decide pela largura da TELA: de 768 px em diante o desenho é o de 40
    // nós (14 e 26), mesmo na coluna estreita da Passagem; as posições são normalizadas pelo raio do
    // anel externo, então o Sigma as ajusta ao quadro real.
    const layout = calcularLayout({
      centro: { id: centro.id, tipo: centro.tipo },
      nos: corte.map((no) => ({ id: no.id, tipo: no.setor })),
      larguraPx: largo ? Math.max(quadro, QUADRO_LARGO.larguraPx) : quadro,
      alturaPx: largo ? QUADRO_LARGO.alturaPx : ALTURA_DO_QUADRO_ESTREITO_PX,
    });
    const dados = montarDadosDoDesenho({
      layout,
      ligacoes: corte.map((no) => ({
        id: no.id,
        rotulo: no.rotulo,
        tipo: no.setor,
        origem: no.origem,
      })),
      centroId: centro.id,
      rotuloDoCentro: centro.rotulo,
      tipoDoCentro: centro.tipo,
    });
    const noDesenho = new Set(dados.nos.map((no) => no.id));
    setDesenhado({ dados, mostrados: corte.filter((no) => noDesenho.has(no.id)) });
    setSelecionadoId(null);
    setFalha(null);
    setTentativa((n) => n + 1);
    setVisao("desenho");
    return true;
  }

  function aoEscolher(escolhida: Visao) {
    if (escolhida === visao) return;
    if (escolhida === "desenho") {
      if (abrirODesenho()) setAnuncio(DESENHO.anunciandoDesenho);
      return;
    }
    setVisao("lista");
    setDesenhado(null);
    setSelecionadoId(null);
    setFalha(null);
    setAnuncio(DESENHO.anunciandoLista);
  }

  // O desenho aberto numa largura e a tela redimensionada deixavam o layout velho: de 1280 para a tela estreita ficavam 40 nós a 27 px um do outro, com os
  // alvos de toque de 44 px sobrepostos; de 390 para 320 px, 24 nós onde só cabem 23 (revisão cruzada da Fase 3, plano 03-69). Largura nova refaz o corte
  // e o layout, depois de um respiro (arrastar a janela dispara dezenas de eventos). Mudar só a ALTURA (a barra de endereço do celular) não refaz nada.
  // biome-ignore lint/correctness/useExhaustiveDependencies: abrirODesenho é recriada a cada render; só interessa a largura, lida por ref
  useEffect(() => {
    if (visao !== "desenho") return;
    let espera: ReturnType<typeof setTimeout> | undefined;
    const aoRedimensionar = () => {
      clearTimeout(espera);
      espera = setTimeout(() => {
        if (larguraDoDesenho.current !== null && window.innerWidth !== larguraDoDesenho.current)
          abrirODesenho();
      }, ESPERA_DO_REDIMENSIONAMENTO_MS);
    };
    window.addEventListener("resize", aoRedimensionar);
    return () => {
      clearTimeout(espera);
      window.removeEventListener("resize", aoRedimensionar);
    };
  }, [visao, nos, centro]);

  const selecionado = desenhado?.mostrados.find((no) => no.id === selecionadoId) ?? null;
  const acao = falha ? acaoDaFalha(falha) : null;

  return (
    <div ref={raiz} className="flex flex-col gap-6">
      <AlternarVisao
        visao={visao}
        aoEscolher={aoEscolher}
        desenhoIndisponivel={semWebgl}
        anuncio={anuncio}
      />

      {falha ? (
        <StatusMessage
          tipo="aviso"
          acao={
            acao ? (
              <Button type="button" variant="secondary" onClick={() => abrirODesenho()}>
                {acao}
              </Button>
            ) : undefined
          }
        >
          {avisoDaFalha(falha).replace(/^Atenção\. /, "")}
        </StatusMessage>
      ) : null}

      {visao === "desenho" && desenhado ? (
        <div data-slot="visao-desenho" className="flex flex-col gap-4">
          <p
            data-slot="centro-do-desenho"
            className="text-meta text-ink-muted [overflow-wrap:anywhere]"
          >
            {DESENHO.noCentro(centro.rotulo)}
          </p>
          <CarregarDesenho
            key={tentativa}
            ref={maos}
            dados={desenhado.dados}
            centroId={centro.id}
            nome={centro.rotulo}
            selecionadoId={selecionadoId}
            aoSelecionar={(id) => setSelecionadoId(id === centro.id ? null : id)}
            aoFalhar={aoFalhar}
          />
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label={DESENHO.ampliar}
              onClick={() => maos.current?.ampliar()}
            >
              <ZoomIn aria-hidden="true" strokeWidth={1.5} />
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label={DESENHO.reduzir}
              onClick={() => maos.current?.reduzir()}
            >
              <ZoomOut aria-hidden="true" strokeWidth={1.5} />
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="icon"
              aria-label={DESENHO.centralizar}
              onClick={() => maos.current?.centralizar()}
            >
              <LocateFixed aria-hidden="true" strokeWidth={1.5} />
            </Button>
          </div>
          <div className="flex items-center gap-3">
            <AmostraDeTraco />
            <p data-slot="legenda-do-desenho" className="text-meta text-ink-muted">
              {LEGENDA_DO_DESENHO}
            </p>
          </div>
          <p
            data-slot="gesto-de-toque"
            className="text-meta hidden text-ink-muted pointer-coarse:block"
          >
            {DESENHO.gestoDuplo}
          </p>
          <DetalheDoNo no={selecionado} />
          <ListaDosNos nos={desenhado.mostrados} nivelDoTitulo={nivelDoTitulo} />
        </div>
      ) : (
        children
      )}
    </div>
  );
}
