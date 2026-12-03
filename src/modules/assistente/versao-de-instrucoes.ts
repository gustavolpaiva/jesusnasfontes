import { createHash } from "node:crypto";
import {
  GRAMATICA_VERSAO,
  MAX_CARACTERES_DA_PERGUNTA,
  montarMensagens,
  PROMPT_DE_SISTEMA,
} from "./instrucoes";
import { LIMIAR_INICIAL } from "./limiar";
import { ModeloSemPrecoError, TABELA_DE_NEURONS } from "./neurons";

// Versão de instruções do Assistente (plano 04-23b, ASST-13, AD-07). É um `sha256` CALCULADO no código sobre tudo o que de fato
// decide o comportamento do Assistente: o prompt de sistema, a gramática de saída, o limiar do validador, a linha de preço do modelo
// na tabela de neurons, o modelo, o motor, os parâmetros do motor, a configuração de recuperação e o gabarito da montagem das
// mensagens. O atestado do portão (`aprovacao.ts`) só vale para a versão que ele registrou: mudar QUALQUER componente muda o hash e o
// banco recusa ligar (migração 0050) até haver nova aprovação, sem depender de alguém lembrar de subir um número.
//
// Módulo PURO: sem ambiente, sem banco, sem rede, sem relógio, sem aleatoriedade. A serialização é canônica (chaves ordenadas em
// todos os níveis, ordem de lista preservada, números só finitos), então o mesmo conteúdo dá o mesmo hash em qualquer processo.
// Nenhum erro repete valor recebido (os parâmetros do motor e a recuperação são configuração, mas o texto fixo evita qualquer eco).

/** Marca do formato da serialização: mudar a FORMA do que se serializa é uma decisão explícita e muda todos os hashes. */
const MARCA_DO_FORMATO = "versao-de-instrucoes-v1";

/** Os nomes dos componentes que entram no hash, na ordem em que `montarComponentes` os monta (relatório e teste de mutação). */
export const COMPONENTES_DA_VERSAO = [
  "prompt_de_sistema",
  "gramatica_versao",
  "limiar",
  "neurons_do_modelo",
  "modelo",
  "motor",
  "parametros_do_motor",
  "recuperacao",
  "montagem_das_mensagens",
] as const;

export type ComponenteDaVersao = (typeof COMPONENTES_DA_VERSAO)[number];

/** Valor JSON de configuração. `undefined`, função, `bigint`, `NaN` e infinito NÃO são valores JSON e reprovam. */
export type ValorJson =
  | null
  | boolean
  | number
  | string
  | readonly ValorJson[]
  | { readonly [chave: string]: ValorJson };

export type ObjetoJson = { readonly [chave: string]: ValorJson };

export type EntradaDaVersao = {
  /** Identificador do motor (o mesmo `[a-z0-9-]{1,80}` que o atestado e o banco exigem). */
  readonly motor: string;
  /** Modelo (ASCII visível, 1 a 200; o mesmo que o atestado e o banco exigem). Tem de ter linha na tabela de neurons. */
  readonly modelo: string;
  /** Parâmetros do motor que mudam o comportamento (ex.: `enableThinking`, `rejectIfBusy`, `campoDeMaxTokens`, `timeoutMs`). */
  readonly parametrosDoMotor: ObjetoJson;
  /**
   * Configuração de recuperação, OPACA para este módulo: quem a define é o plano 04-26a e a calibração é o 04-41 (k, top, K por
   * braço, braços ligados, limiar de similaridade). A ordem de uma lista conta (é parte da configuração).
   */
  readonly recuperacao: ObjetoJson;
};

/** O que vem do próprio código do módulo, injetável SÓ para o teste mutar um componente por vez numa cópia. */
export type FonteDaVersao = {
  readonly promptDeSistema: string;
  readonly gramaticaVersao: number;
  readonly limiar: Readonly<Record<string, number>>;
  readonly tabelaDeNeurons: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly montarMensagens: typeof montarMensagens;
  readonly maxCaracteresDaPergunta: number;
};

export const FONTE_REAL: FonteDaVersao = Object.freeze({
  promptDeSistema: PROMPT_DE_SISTEMA,
  gramaticaVersao: GRAMATICA_VERSAO,
  limiar: LIMIAR_INICIAL,
  tabelaDeNeurons: TABELA_DE_NEURONS,
  montarMensagens,
  maxCaracteresDaPergunta: MAX_CARACTERES_DA_PERGUNTA,
});

/** Erro de uso: texto fixo por motivo, nunca o valor recebido. */
export class ErroDeVersaoDeInstrucoes extends Error {
  constructor(motivo: string) {
    super(`versão de instruções: ${motivo}`);
    this.name = "ErroDeVersaoDeInstrucoes";
  }
}

const MOTOR_VALIDO = /^[a-z0-9-]{1,80}$/;
const MODELO_VALIDO = /^[!-~]{1,200}$/;
const PROFUNDIDADE_MAXIMA = 32;

function serializar(valor: unknown, profundidade: number): string {
  if (profundidade > PROFUNDIDADE_MAXIMA) {
    throw new ErroDeVersaoDeInstrucoes("configuração funda demais (ou com ciclo)");
  }
  if (valor === null) return "null";
  switch (typeof valor) {
    case "boolean":
      return valor ? "true" : "false";
    case "string":
      return JSON.stringify(valor);
    case "number":
      if (!Number.isFinite(valor)) {
        throw new ErroDeVersaoDeInstrucoes("número que não é finito");
      }
      return JSON.stringify(valor);
    case "object":
      break;
    default:
      throw new ErroDeVersaoDeInstrucoes("valor que não é JSON");
  }

  if (Array.isArray(valor)) {
    const itens: string[] = [];
    for (let i = 0; i < valor.length; i++) {
      if (!Object.hasOwn(valor, i)) throw new ErroDeVersaoDeInstrucoes("lista com buraco");
      itens.push(serializar(valor[i], profundidade + 1));
    }
    return `[${itens.join(",")}]`;
  }

  const prototipo = Object.getPrototypeOf(valor);
  if (prototipo !== Object.prototype && prototipo !== null) {
    throw new ErroDeVersaoDeInstrucoes("objeto que não é simples");
  }
  const campos: string[] = [];
  for (const chave of Object.keys(valor).sort()) {
    const descritor = Object.getOwnPropertyDescriptor(valor, chave);
    if (descritor === undefined || !("value" in descritor)) {
      throw new ErroDeVersaoDeInstrucoes("propriedade calculada");
    }
    campos.push(`${JSON.stringify(chave)}:${serializar(descritor.value, profundidade + 1)}`);
  }
  return `{${campos.join(",")}}`;
}

function exigirObjetoSimples(valor: unknown, nome: string): void {
  if (
    valor === null ||
    typeof valor !== "object" ||
    Array.isArray(valor) ||
    (Object.getPrototypeOf(valor) !== Object.prototype && Object.getPrototypeOf(valor) !== null)
  ) {
    throw new ErroDeVersaoDeInstrucoes(`${nome} precisa ser um objeto simples`);
  }
}

/**
 * Sonda FIXA da montagem das mensagens: dez trechos, um deles longo (corta o texto e o Resumo), com a fronteira e a pergunta
 * constantes. Ela passa pelo `montarMensagens` de verdade, então o hash cobre o que o prompt de sistema sozinho não cobre: a
 * instrução repetida depois dos dados, o formato dos blocos, o teto de trechos, o corte na palavra e a marca de corte, o
 * empacotamento em mensagens. Nenhum texto de Estudante: tudo aqui é constante deste arquivo.
 */
function sonda(montar: typeof montarMensagens, maxCaracteresDaPergunta: number): ObjetoJson {
  const curto = "Palavra de teste da sonda de instruções, sem sentido próprio.";
  const trechos = [
    { n: 1, texto: curto, apoioPt: "Resumo curto da sonda.", idioma: "pt" },
    {
      n: 2,
      texto: "palavra comprida de teste ".repeat(240),
      apoioPt: "resumo comprido de teste ".repeat(60),
      idioma: "en",
    },
    ...Array.from({ length: 8 }, (_, i) => ({
      n: i + 3,
      texto: `${curto} (${i + 3})`,
      apoioPt: null,
      idioma: "en",
    })),
  ];
  const mensagens = montar({
    pergunta: "Pergunta fixa da sonda de instruções.",
    trechos,
    fronteira: "0123456789abcdef",
  });
  return {
    mensagens: mensagens.map((m) => ({ papel: m.papel, conteudo: m.conteudo })),
    maxCaracteresDaPergunta,
  };
}

/** Os componentes que entram no hash, por nome (`COMPONENTES_DA_VERSAO`), já validados. Útil para o relatório e para o teste. */
export function montarComponentes(
  entrada: EntradaDaVersao,
  fonte: FonteDaVersao = FONTE_REAL,
): Readonly<Record<ComponenteDaVersao, ValorJson>> {
  if (typeof entrada.motor !== "string" || !MOTOR_VALIDO.test(entrada.motor)) {
    throw new ErroDeVersaoDeInstrucoes("motor fora do formato");
  }
  if (typeof entrada.modelo !== "string" || !MODELO_VALIDO.test(entrada.modelo)) {
    throw new ErroDeVersaoDeInstrucoes("modelo fora do formato");
  }
  exigirObjetoSimples(entrada.parametrosDoMotor, "parâmetros do motor");
  exigirObjetoSimples(entrada.recuperacao, "recuperação");
  // Modelo sem preço não funciona em silêncio (neurons.ts) e, portanto, não pode ter versão atestável.
  if (!Object.hasOwn(fonte.tabelaDeNeurons, entrada.modelo)) throw new ModeloSemPrecoError();

  return {
    prompt_de_sistema: fonte.promptDeSistema,
    gramatica_versao: fonte.gramaticaVersao,
    limiar: fonte.limiar,
    neurons_do_modelo: fonte.tabelaDeNeurons[entrada.modelo] as ObjetoJson,
    modelo: entrada.modelo,
    motor: entrada.motor,
    parametros_do_motor: entrada.parametrosDoMotor,
    recuperacao: entrada.recuperacao,
    montagem_das_mensagens: sonda(fonte.montarMensagens, fonte.maxCaracteresDaPergunta),
  };
}

/**
 * Versão de instruções: 64 hexadecimais minúsculos (`sha256`) da serialização canônica dos componentes. Determinística. Lança
 * `ErroDeVersaoDeInstrucoes` (texto fixo) para motor ou modelo fora do formato do atestado ou configuração que não é JSON, e
 * `ModeloSemPrecoError` para modelo sem linha na tabela de neurons.
 */
export function calcularVersaoDeInstrucoes(
  entrada: EntradaDaVersao,
  fonte: FonteDaVersao = FONTE_REAL,
): string {
  const componentes = montarComponentes(entrada, fonte);
  const canonico = serializar({ formato: MARCA_DO_FORMATO, componentes }, 0);
  return createHash("sha256").update(canonico, "utf8").digest("hex");
}
