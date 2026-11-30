"use client";

// O desenho das ligações (plano 03-43; MAPA-07, D-22; 03-UI-SPEC tela 6 e "Cores do desenho").
// Este é o ÚNICO arquivo que importa `sigma` e `graphology`; quem o carrega é `carregar-desenho.tsx`,
// sob demanda e sem SSR, de modo que nenhum byte do Sigma vai no pacote de quem fica na lista.
//
// O Sigma 4.0.6 tem poucas semanas e o que ele faz sem WebGL2 não foi medido; por isso toda falha
// vira queda para a lista com o motivo (nunca tela vazia): detecção de WebGL2 nossa, `try/catch`
// no construtor, ouvinte de `webglcontextlost` e `kill()` na limpeza. O desenho é complementar: a
// lista é a via garantida, e este canvas fica fora da ordem de Tab (`role="img"`, sem `tabindex`).
//
// A API é a do Sigma 4 (estilos e primitivos declarativos), não a do 3 que o exemplo da pesquisa
// mostra: o tracejado da aresta inferida é a camada `layerDashed`, e as cores são ATRIBUTOS do
// grafo (o WebGL não lê CSS), reescritos quando o tema muda.

import Graph from "graphology";
import { type Ref, useEffect, useImperativeHandle, useRef } from "react";
import Sigma, { DEFAULT_STYLES } from "sigma";
import { layerDashed, layerPlain } from "sigma/rendering";
import { type CoresDoDesenho, lerCoresDoDesenho } from "@/modules/mapa/cores-do-desenho";
import { CLASSE_DO_QUADRO_DO_DESENHO, type DadosDoDesenho } from "@/modules/mapa/dados-do-desenho";
import {
  colocarRotulos,
  type NoParaRotular,
  type PosicaoDoRotulo,
  type RotuloColocado,
} from "@/modules/mapa/rotulos-do-desenho";
import { DESENHO } from "@/modules/mapa/textos";
import { type MotivoDaFalha, suportaWebgl2 } from "@/modules/mapa/webgl";

/** As mãos do desenho: os três botões de ícone (Ampliar, Reduzir, Centralizar o desenho). */
export type MaosDoDesenho = {
  ampliar: () => void;
  reduzir: () => void;
  centralizar: () => void;
};

export type MapaCanvasProps = {
  dados: DadosDoDesenho;
  /** O id do nó central: sempre rotulado. */
  centroId: string;
  /** O nome do nó central, para o nome acessível do desenho. */
  nome: string;
  /** O nó selecionado (ganha `highlighted`, tamanho 12 e rótulo sempre visível); `null` limpa. */
  selecionadoId: string | null;
  /** Tocar num nó seleciona (devolve o id); tocar fora limpa (devolve `null`). Nunca navega. */
  aoSelecionar: (id: string | null) => void;
  /** Chamado uma vez quando o desenho não pode seguir: a tela volta para a lista com o motivo. */
  aoFalhar: (motivo: MotivoDaFalha) => void;
  ref?: Ref<MaosDoDesenho>;
};

/** O tamanho do nó comum, se o atributo faltar. */
const TAMANHO_DO_NO = 10;
/** O tamanho do nó selecionado (03-UI-SPEC "Cores do desenho"). */
const TAMANHO_SELECIONADO = 12;
/** O rótulo do nó, em px (03-UI-SPEC §6, item 8 e "Cores do desenho"). */
const TAMANHO_DO_ROTULO = 15;
/** A espessura da aresta, em px. */
const ESPESSURA_DA_ARESTA = 2;
/** O padrão do tracejado da aresta inferida, em px. */
const TRACO_PX = 8;
const VAZIO_PX = 6;
/** O corpo cheio da aresta inferida fica transparente: só o tracejado aparece. */
const TRANSPARENTE = "rgba(0, 0, 0, 0)";

type AtributosDoNo = {
  label: string;
  x: number;
  y: number;
  tamanho: number;
  tipo: string;
  central: boolean;
  color: string;
  corRotulo: string;
  /** Decidido por `colocarRotulos` a cada quadro: só o rótulo que cabe aparece (03-52). */
  rotuloVisivel: boolean;
  rotuloPosicao: PosicaoDoRotulo;
};

type AtributosDaAresta = {
  origem: "extraida" | "inferida";
  /** A cor do tracejado e (extraída) do corpo; o Sigma a lê como atributo `color`. */
  color: string;
  /** A cor do corpo cheio: a da aresta se extraída, transparente se inferida. */
  corCheia: string;
  /** Tamanho do traço e do vazio em px; ausente (extraída) = sem tracejado, só o corpo cheio. */
  traco?: number;
  vazio?: number;
};

function reduzMovimento(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function montarGrafo(dados: DadosDoDesenho, centroId: string, cores: CoresDoDesenho) {
  const grafo = new Graph<AtributosDoNo, AtributosDaAresta>({ type: "undirected" });
  for (const no of dados.nos) {
    grafo.addNode(no.id, {
      label: no.rotulo,
      x: no.x,
      y: no.y,
      tamanho: no.tamanho,
      tipo: no.tipo,
      central: no.id === centroId,
      color: cores.no,
      corRotulo: cores.rotulo,
      rotuloVisivel: false,
      rotuloPosicao: "right",
    });
  }
  for (const aresta of dados.arestas) {
    const inferida = aresta.origem === "inferida";
    grafo.addEdge(aresta.de, aresta.para, {
      origem: aresta.origem,
      color: cores.aresta,
      corCheia: inferida ? TRANSPARENTE : cores.aresta,
      ...(inferida ? { traco: TRACO_PX, vazio: VAZIO_PX } : {}),
    });
  }
  return grafo;
}

function aplicarCores(grafo: Graph<AtributosDoNo, AtributosDaAresta>, cores: CoresDoDesenho) {
  grafo.updateEachNodeAttributes((_no, atributos) => ({
    ...atributos,
    color: cores.no,
    corRotulo: cores.rotulo,
  }));
  grafo.updateEachEdgeAttributes((_aresta, atributos) => ({
    ...atributos,
    color: cores.aresta,
    corCheia: atributos.origem === "inferida" ? TRANSPARENTE : cores.aresta,
  }));
}

function criarSigma(
  grafo: Graph<AtributosDoNo, AtributosDaAresta>,
  container: HTMLElement,
  familiaDoCorpo: string,
) {
  const semAnimacao = reduzMovimento();
  return new Sigma(grafo, container, {
    primitives: {
      edges: {
        // Variáveis do estilo: as camadas só leem atributos que o estilo expõe (os dados já avaliados).
        variables: {
          corCheia: { type: "color", default: TRANSPARENTE },
          traco: { type: "number", default: 0 },
          vazio: { type: "number", default: 0 },
        },
        // O corpo cheio (extraída) por baixo e o tracejado (inferida) por cima: a camada tracejada
        // fica transparente onde o atributo `traco` não existe, e o corpo da inferida é
        // transparente; assim cada aresta mostra só o seu traço, sem depender de cor.
        layers: [
          layerPlain({ color: { attribute: "corCheia", default: TRANSPARENTE } }),
          layerDashed({
            dashColor: { attribute: "color" },
            dashSize: { attribute: "traco", mode: "pixels" },
            gapSize: { attribute: "vazio", mode: "pixels" },
          }),
        ],
      },
    },
    styles: {
      nodes: [
        DEFAULT_STYLES.nodes,
        {
          // Funções de valor, não condicionais `then/else` do Sigma: o lint do projeto proíbe `then`.
          size: (atributos, estado) =>
            estado.isHighlighted
              ? Math.max(Number(atributos.tamanho ?? TAMANHO_DO_NO), TAMANHO_SELECIONADO)
              : Number(atributos.tamanho ?? TAMANHO_DO_NO),
          color: { attribute: "color" },
          labelColor: { attribute: "corRotulo" },
          labelSize: TAMANHO_DO_ROTULO,
          labelFont: familiaDoCorpo,
          // Quem ganha rótulo e onde é decisão nossa (`colocarRotulos`, a cada quadro): o Sigma não sabe de colisão com
          // outro nó nem da borda do quadro. O que não cabe fica sem rótulo; o nome continua na lista dos nós.
          labelVisibility: (atributos) => (atributos.rotuloVisivel === true ? "visible" : "hidden"),
          labelPosition: (atributos) => atributos.rotuloPosicao ?? "right",
          // O fundo branco que o Sigma põe ao passar o mouse some no tema escuro: sem fundo.
          backdropVisibility: "hidden",
        },
      ],
      edges: [DEFAULT_STYLES.edges, { size: ESPESSURA_DA_ARESTA, color: { attribute: "color" } }],
    },
    settings: {
      // Tamanhos em px de tela: o padrão do Sigma 4.0.6 é "positions" (tamanho em unidades do grafo,
      // que nos 312 px do celular faz um nó de tamanho 10 cobrir o quadro todo, medido no navegador).
      itemSizesReference: "screen",
      // Um dedo rola a página; dois movem e ampliam o desenho. A roda do mouse só amplia com Ctrl.
      gestureTarget: "shared",
      sharedGestureTouchMessage: DESENHO.gestoDeToque,
      sharedGestureWheelMessage: DESENHO.gestoDoTeclado,
      sharedGestureAppleWheelMessage: DESENHO.gestoDoTeclado,
      // Alvo de toque de 44 px num nó de tamanho 10; sem arrastar nó; sem rótulo de aresta.
      nodePickingPadding: 12,
      // A folga do quadro é a margem do layout (24 px, 03-34): o padrão do Sigma (30 px) encolhia o anel externo em 6 px de raio e a
      // corda entre dois nós descia de 44 px a 43,6 px em 320 px (medido no 03-52).
      stagePadding: 24,
      enableNodeDrag: false,
      renderEdgeLabels: false,
      // Sob movimento reduzido nenhum gesto anima a câmera.
      ...(semAnimacao
        ? { zoomDuration: 0, doubleClickZoomingDuration: 0, inertiaDuration: 0 }
        : {}),
    },
  });
}

export function MapaCanvas({
  dados,
  centroId,
  nome,
  selecionadoId,
  aoSelecionar,
  aoFalhar,
  ref,
}: MapaCanvasProps) {
  const quadro = useRef<HTMLDivElement>(null);
  // A moldura (com a borda de 1 px) é de fora e o Sigma mede só o interior: sem isso o canvas media 2 px a mais que a largura
  // interna do quadro (03-51, medido em 92 conferências; 03-52).
  const moldura = useRef<HTMLDivElement>(null);
  const sobOPonteiroRef = useRef<string | null>(null);
  const recolocarRef = useRef<(() => void) | null>(null);
  const sigmaRef = useRef<Sigma<AtributosDoNo, AtributosDaAresta> | null>(null);
  const destacadoRef = useRef<string | null>(null);
  // O desenho é montado uma vez por `dados`; os chamadores trocam de função a cada renderização,
  // então o efeito lê sempre a mais nova por estas referências, sem se refazer por causa delas.
  const aoSelecionarRef = useRef(aoSelecionar);
  const aoFalharRef = useRef(aoFalhar);
  const selecionadoRef = useRef(selecionadoId);
  useEffect(() => {
    aoSelecionarRef.current = aoSelecionar;
    aoFalharRef.current = aoFalhar;
    selecionadoRef.current = selecionadoId;
  });

  useImperativeHandle(ref, () => {
    const opcoes = () => (reduzMovimento() ? { duration: 0 } : {});
    return {
      ampliar: () => void sigmaRef.current?.getCamera().zoomIn(opcoes()),
      reduzir: () => void sigmaRef.current?.getCamera().zoomOut(opcoes()),
      centralizar: () => void sigmaRef.current?.getCamera().reset(opcoes()),
    };
  }, []);

  useEffect(() => {
    const container = quadro.current;
    if (!container) return;
    let falhou = false;
    const falhar = (motivo: MotivoDaFalha) => {
      if (falhou) return;
      falhou = true;
      aoFalharRef.current(motivo);
    };

    // Detecção nossa: o comportamento do Sigma sem WebGL2 não foi medido.
    if (!suportaWebgl2(document)) {
      falhar("sem-webgl2");
      return;
    }

    let cores: CoresDoDesenho;
    try {
      cores = lerCoresDoDesenho(getComputedStyle(document.documentElement));
    } catch {
      falhar("erro");
      return;
    }

    let grafo: Graph<AtributosDoNo, AtributosDaAresta>;
    let sigma: Sigma<AtributosDoNo, AtributosDaAresta>;
    try {
      grafo = montarGrafo(dados, centroId, cores);
      sigma = criarSigma(grafo, container, getComputedStyle(document.body).fontFamily);
    } catch {
      container.replaceChildren();
      falhar("erro");
      return;
    }
    // O layout normaliza as posições pelo raio do anel externo: o quadro do grafo é sempre [-1, 1] nos dois eixos, tenha o
    // desenho um vizinho ou quarenta. Sem isso o Sigma ajusta o desenho à caixa dos nós e, com poucos vizinhos, o nó central
    // pode sair do meio do quadro (03-44, hipótese medida no 03-52).
    sigma.setCustomBBox({ x: [-1, 1], y: [-1, 1] });
    sigmaRef.current = sigma;

    sigma.on("clickNode", ({ node }) => aoSelecionarRef.current(node));
    sigma.on("clickStage", () => aoSelecionarRef.current(null));

    // Os rótulos são recolocados a cada quadro (câmera, tamanho, seleção, ponteiro): quem cabe ganha rótulo, quem não cabe fica sem.
    const fonte = getComputedStyle(document.body).fontFamily;
    const regua = document.createElement("canvas").getContext("2d");
    if (regua) regua.font = `${TAMANHO_DO_ROTULO}px ${fonte}`;
    const larguraDe = (texto: string) =>
      regua ? regua.measureText(texto).width : texto.length * TAMANHO_DO_ROTULO * 0.55;
    let chaveDosRotulos = "";
    let chaveDaGeometria = "";
    const publicar = (
      nos: NoParaRotular[],
      colocados: RotuloColocado[],
      largura: number,
      altura: number,
    ) => {
      const arredondar = (n: number) => Math.round(n * 10) / 10;
      const geometria = JSON.stringify({
        largura,
        altura,
        selecionado: selecionadoRef.current,
        nos: nos.map((n) => ({
          id: n.id,
          x: arredondar(n.x),
          y: arredondar(n.y),
          raio: arredondar(n.raio),
          central: n.central === true,
        })),
        rotulos: colocados.map((r) => ({
          id: r.id,
          posicao: r.posicao,
          x0: arredondar(r.x0),
          y0: arredondar(r.y0),
          x1: arredondar(r.x1),
          y1: arredondar(r.y1),
        })),
      });
      if (geometria === chaveDaGeometria) return;
      chaveDaGeometria = geometria;
      moldura.current?.setAttribute("data-rotulos", geometria);
    };
    const recolocarOsRotulos = () => {
      const { width, height } = sigma.getDimensions();
      if (!width || !height) return;
      const nos: NoParaRotular[] = grafo.mapNodes((id, a) => {
        const realcado = id === selecionadoRef.current;
        const ponto = sigma.graphToViewport({ x: a.x, y: a.y });
        return {
          id,
          x: ponto.x,
          y: ponto.y,
          raio: sigma.scaleSize(realcado ? Math.max(a.tamanho, TAMANHO_SELECIONADO) : a.tamanho),
          largura: larguraDe(a.label),
          central: a.central,
          obrigatorio: realcado || id === sobOPonteiroRef.current,
        };
      });
      const colocados = colocarRotulos(nos, {
        largura: width,
        altura: height,
        alturaDoTexto: Math.ceil(TAMANHO_DO_ROTULO * 1.25),
      });
      publicar(nos, colocados, width, height);
      const chave = colocados.map((r) => `${r.id}:${r.posicao}`).join("|");
      if (chave === chaveDosRotulos) return;
      chaveDosRotulos = chave;
      const porId = new Map(colocados.map((r) => [r.id, r.posicao]));
      grafo.updateEachNodeAttributes((id, a) => ({
        ...a,
        rotuloVisivel: porId.has(id),
        rotuloPosicao: porId.get(id) ?? a.rotuloPosicao,
      }));
    };
    recolocarRef.current = recolocarOsRotulos;
    // Depois de cada quadro desenhado (o primeiro já tem a câmera ajustada): a segunda passada acha a mesma chave e para.
    sigma.on("afterRender", recolocarOsRotulos);
    sigma.on("enterNode", ({ node }) => {
      sobOPonteiroRef.current = node;
      recolocarOsRotulos();
    });
    sigma.on("leaveNode", () => {
      sobOPonteiroRef.current = null;
      recolocarOsRotulos();
    });

    // `webglcontextlost` não borbulha; a captura no quadro o pega antes do próprio Sigma.
    const aoPerderContexto = () => falhar("contexto-perdido");
    container.addEventListener("webglcontextlost", aoPerderContexto, true);

    // O tema muda por `data-tema` no <html> ou pelo aparelho (`prefers-color-scheme`): relê os
    // tokens, reescreve as cores do grafo e redesenha. Token ilegível mantém as cores anteriores.
    const aoMudarOTema = () => {
      try {
        aplicarCores(grafo, lerCoresDoDesenho(getComputedStyle(document.documentElement)));
        sigma.refresh();
      } catch {
        // mantém as cores atuais: um desenho na cor errada ainda é legível, tela vazia não é.
      }
    };
    const observador = new MutationObserver(aoMudarOTema);
    observador.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-tema"],
    });
    const esquema = window.matchMedia("(prefers-color-scheme: dark)");
    esquema.addEventListener("change", aoMudarOTema);

    // O que já estava selecionado ao montar.
    const inicial = selecionadoRef.current;
    if (inicial && grafo.hasNode(inicial)) {
      sigma.setNodeState(inicial, { isHighlighted: true });
      destacadoRef.current = inicial;
    }

    return () => {
      container.removeEventListener("webglcontextlost", aoPerderContexto, true);
      esquema.removeEventListener("change", aoMudarOTema);
      observador.disconnect();
      sigmaRef.current = null;
      recolocarRef.current = null;
      sobOPonteiroRef.current = null;
      destacadoRef.current = null;
      sigma.kill();
    };
  }, [dados, centroId]);

  // A seleção muda sem refazer o desenho: só o estado `isHighlighted` dos nós.
  useEffect(() => {
    const sigma = sigmaRef.current;
    if (!sigma) return;
    const grafo = sigma.getGraph();
    const anterior = destacadoRef.current;
    if (anterior && grafo.hasNode(anterior)) sigma.setNodeState(anterior, { isHighlighted: false });
    if (selecionadoId && grafo.hasNode(selecionadoId)) {
      sigma.setNodeState(selecionadoId, { isHighlighted: true });
      destacadoRef.current = selecionadoId;
    } else {
      destacadoRef.current = null;
    }
    // O selecionado passa a ter prioridade na colocação dos rótulos.
    selecionadoRef.current = selecionadoId;
    recolocarRef.current?.();
  }, [selecionadoId]);

  return (
    <div
      ref={moldura}
      role="img"
      aria-label={DESENHO.nomeDoCanvas(nome)}
      className={`relative overflow-hidden ${CLASSE_DO_QUADRO_DO_DESENHO}`}
    >
      <div ref={quadro} className="absolute inset-0" />
    </div>
  );
}
