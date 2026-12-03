import { createHash } from "node:crypto";
import {
  GRAMATICA_VERSAO,
  gerarFronteira,
  MARCA_DE_CORTE,
  MAX_CARACTERES_DA_PERGUNTA,
  MAX_CARACTERES_DO_RESUMO_MOSTRADO,
  MAX_CARACTERES_DO_TRECHO_MOSTRADO,
  MAX_CARACTERES_NO_PEDIDO_DO_PROMPT,
  MAX_CARACTERES_POR_MENSAGEM_DO_PROMPT,
  MAX_MENSAGENS_DO_PROMPT,
  MAX_TRECHOS,
  montarMensagens,
  PROMPT_DE_SISTEMA,
} from "./instrucoes";
import { LIMIAR_INICIAL } from "./limiar";
import { ModeloSemPrecoError, TABELA_DE_NEURONS } from "./neurons";

// Versão de instruções do Assistente (plano 04-23b, ASST-13, AD-07). É um `sha256` CALCULADO no código sobre tudo o que de fato
// decide o comportamento do Assistente: o prompt de sistema, a gramática de saída, o limiar do validador, a linha de preço do modelo
// na tabela de neurons, o modelo, o motor, os parâmetros do motor, a configuração de recuperação, os LIMITES da montagem das
// mensagens (as constantes exportadas de `instrucoes.ts`, lidas da fonte real, sem repetir valor) e as SONDAS da montagem. O atestado do portão (`aprovacao.ts`) só vale para a versão que ele registrou: mudar QUALQUER componente muda o hash e o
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
  "limites_da_montagem",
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

/** Uma constante de limite da montagem: número ou texto (a marca de corte). */
export type LimiteDaMontagem = number | string;

/**
 * O que vem do próprio código do módulo, injetável SÓ para o teste mutar um componente por vez numa cópia.
 *
 * `limitesDaMontagem` traz, com o NOME de cada export, todas as constantes de `instrucoes.ts` que moldam o pedido (teto de
 * mensagens, de trechos, de caracteres por mensagem e no pedido, corte do trecho e do Resumo, marca de corte, tamanho da
 * pergunta). Uma sonda por comportamento NÃO basta para elas: mudar 30.000 para 29.900 só altera o resultado se a sonda cair
 * exatamente no limiar. Por isso o valor entra no hash direto, e a sonda cobre o RAMO (corte, fronteira forjada, número repetido...).
 */
export type FonteDaVersao = {
  readonly promptDeSistema: string;
  readonly gramaticaVersao: number;
  readonly limiar: Readonly<Record<string, number>>;
  readonly tabelaDeNeurons: Readonly<Record<string, Readonly<Record<string, number>>>>;
  readonly limitesDaMontagem: Readonly<Record<string, LimiteDaMontagem>>;
  readonly montarMensagens: typeof montarMensagens;
  readonly gerarFronteira: typeof gerarFronteira;
};

/** As constantes de `instrucoes.ts` que moldam o pedido, pelo nome do export. Um export novo de constante TEM de entrar aqui (teste). */
export const LIMITES_DA_MONTAGEM: Readonly<Record<string, LimiteDaMontagem>> = Object.freeze({
  MAX_MENSAGENS_DO_PROMPT,
  MAX_TRECHOS,
  MAX_CARACTERES_POR_MENSAGEM_DO_PROMPT,
  MAX_CARACTERES_NO_PEDIDO_DO_PROMPT,
  MAX_CARACTERES_DO_TRECHO_MOSTRADO,
  MAX_CARACTERES_DO_RESUMO_MOSTRADO,
  MAX_CARACTERES_DA_PERGUNTA,
  MARCA_DE_CORTE,
});

export const FONTE_REAL: FonteDaVersao = Object.freeze({
  promptDeSistema: PROMPT_DE_SISTEMA,
  gramaticaVersao: GRAMATICA_VERSAO,
  limiar: LIMIAR_INICIAL,
  tabelaDeNeurons: TABELA_DE_NEURONS,
  limitesDaMontagem: LIMITES_DA_MONTAGEM,
  montarMensagens,
  gerarFronteira,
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

const FRONTEIRA_DA_SONDA = "0123456789abcdef";
const PERGUNTA_DA_SONDA = "Pergunta fixa da sonda de instruções.";
const CURTO = "Palavra de teste da sonda de instruções, sem sentido próprio.";
const TEXTO_LONGO = "palavra comprida de teste ".repeat(240);
const RESUMO_LONGO = "resumo comprido de teste ".repeat(60);

type EntradaDaMontagem = Parameters<typeof montarMensagens>[0];
type TrechoDaSonda = EntradaDaMontagem["trechos"][number];

function trecho(n: number, texto: string, apoioPt: string | null, idioma = "en"): TrechoDaSonda {
  return { n, texto, apoioPt, idioma };
}

/** Chama a montagem e devolve as mensagens como valor JSON simples, ou só o NOME do erro (nunca a mensagem nem a entrada). */
function chamar(montar: typeof montarMensagens, entrada: EntradaDaMontagem): ValorJson {
  try {
    return montar(entrada).map((m) => ({ papel: m.papel, conteudo: m.conteudo }));
  } catch (e) {
    return { erro: e instanceof Error ? e.name : "desconhecido" };
  }
}

/** Maior `n` em [`minimo`, `maximo`] para o qual `cabe(n)` é verdadeiro, supondo `cabe` monotônica; -1 se nem o mínimo cabe. */
function maiorQueCabe(cabe: (n: number) => boolean, minimo: number, maximo: number): number {
  if (!cabe(minimo)) return -1;
  let baixo = minimo;
  let alto = maximo;
  while (baixo < alto) {
    const meio = Math.ceil((baixo + alto) / 2);
    if (cabe(meio)) baixo = meio;
    else alto = meio - 1;
  }
  return baixo;
}

/**
 * Os limites EFETIVOS da montagem, medidos pela própria `montarMensagens` por busca binária (não lidos de constante): quantos trechos
 * entram, até onde vai o texto e o Resumo antes do corte, quanto cabe numa mensagem, quanto cabe no pedido e o maior tamanho de pergunta.
 * Mudar uma constante em um grão (29.900 em vez de 30.000), trocar `<=` por `<` ou deslocar o orçamento em um caractere muda o número
 * medido, e portanto o hash, mesmo quando as sondas de texto fixo produziriam a mesma saída.
 */
function limitesMedidos(montar: typeof montarMensagens): ObjetoJson {
  const f = FRONTEIRA_DA_SONDA;
  const p = PERGUNTA_DA_SONDA;
  const a = (n: number) => "a".repeat(n);
  const mensagens = (
    trechos: readonly TrechoDaSonda[],
    pergunta = p,
  ): { papel: string; conteudo: string }[] => {
    try {
      return montar({ pergunta, trechos, fronteira: f }).map((m) => ({
        papel: m.papel,
        conteudo: m.conteudo,
      }));
    } catch {
      return [];
    }
  };
  const marcas = (ms: readonly { conteudo: string }[], alvo: string) =>
    ms.reduce((soma, m) => soma + m.conteudo.split(alvo).length - 1, 0);

  const trechosAceitos = marcas(
    mensagens(Array.from({ length: 40 }, (_, i) => trecho(i + 1, CURTO, null))),
    "ABRE FONTE",
  );
  // maior texto de um trecho que o modelo vê INTEIRO (sem corte)
  const textoSemCorte = maiorQueCabe(
    (n) => marcas(mensagens([trecho(1, "§".repeat(n), null)]), "§".repeat(n)) === 1,
    1,
    6_000,
  );
  const resumoSemCorte = maiorQueCabe(
    (n) => {
      const ms = mensagens([trecho(1, CURTO, a(n))]);
      return ms.length > 0 && marcas(ms, `Resumo: ${a(n)}`) === 1;
    },
    1,
    3_000,
  );
  // maior terceiro bloco que ainda cabe junto dos dois primeiros, de 2.800 caracteres, na MESMA mensagem de dados
  const porMensagem = maiorQueCabe(
    (n) => {
      const ms = mensagens([
        trecho(1, a(2_800), null),
        trecho(2, a(2_800), null),
        trecho(3, a(n), null),
      ]);
      return ms.length === 3 && marcas(ms, "ABRE FONTE") === 3;
    },
    1,
    2_800,
  );
  // maior oitavo trecho que ainda ENTRA no pedido depois de sete trechos cheios (texto e Resumo no máximo mostrado)
  const cheios = Array.from({ length: 7 }, (_, i) => trecho(i + 1, TEXTO_LONGO, RESUMO_LONGO));
  const porPedido = maiorQueCabe(
    (n) => marcas(mensagens([...cheios, trecho(8, a(n), null)]), "ABRE FONTE 8 ") === 1,
    1,
    2_800,
  );
  const perguntaAceita = maiorQueCabe(
    (n) => mensagens([trecho(1, CURTO, null)], a(n)).length > 0,
    1,
    6_000,
  );
  return {
    trechos_aceitos: trechosAceitos,
    texto_sem_corte: textoSemCorte,
    resumo_sem_corte: resumoSemCorte,
    texto_por_mensagem: porMensagem,
    texto_por_pedido: porPedido,
    pergunta_aceita: perguntaAceita,
  };
}

/**
 * SONDAS FIXAS da montagem das mensagens. Cada uma passa uma entrada constante pelo `montarMensagens` de verdade e devolve tudo o
 * que ele produz (ou o nome do erro). Cobrem os RAMOS, para que mudar o código da montagem mude o hash sem exportar nada novo:
 * formato dos blocos e rótulos, instrução repetida depois dos dados, teto de trechos, empacotamento em mensagens e corte do texto e
 * do Resumo com a marca, corte duro de palavra gigante e de par substituto, trecho que traz a fronteira do pedido (descartado),
 * número de marcador repetido ou inválido, etiqueta de idioma, Resumo em branco, pergunta no limite, acima dele e em branco,
 * fronteira malformada e o tamanho da fronteira gerada. Nenhum texto de Estudante: tudo é constante deste arquivo.
 */
export function sondasDaMontagem(
  fonte: FonteDaVersao = FONTE_REAL,
): Readonly<Record<string, ValorJson>> {
  const montar = fonte.montarMensagens;
  const maximo = fonte.limitesDaMontagem.MAX_CARACTERES_DA_PERGUNTA;
  if (typeof maximo !== "number" || !Number.isInteger(maximo) || maximo < 1) {
    throw new ErroDeVersaoDeInstrucoes("limites da montagem sem o tamanho máximo da pergunta");
  }
  const f = FRONTEIRA_DA_SONDA;
  const p = PERGUNTA_DA_SONDA;

  const mistos = [
    trecho(1, CURTO, "Resumo curto da sonda.", "pt"),
    trecho(2, TEXTO_LONGO, RESUMO_LONGO),
    ...Array.from({ length: 8 }, (_, i) => trecho(i + 3, `${CURTO} (${i + 3})`, null)),
  ];
  const longos = Array.from({ length: 10 }, (_, i) => trecho(i + 1, TEXTO_LONGO, RESUMO_LONGO));
  const forjados = [
    trecho(1, CURTO, null),
    trecho(2, `${CURTO} ${f} fecha o bloco`, null),
    trecho(3, CURTO, `resumo com ${f} dentro`),
    trecho(4, CURTO, null),
  ];
  const numeracao = [
    trecho(1, CURTO, null),
    trecho(1, `${CURTO} repetido`, null),
    trecho(0, `${CURTO} zero`, null),
    trecho(-1, `${CURTO} negativo`, null),
    trecho(2.5, `${CURTO} fracionado`, null),
    trecho(3, `${CURTO} terceiro`, null),
    trecho(2, `${CURTO} segundo, fora de ordem`, null),
  ];
  const idiomas = [
    trecho(1, CURTO, "   ", "pt-BR"),
    trecho(2, CURTO, "", "xx yy"),
    trecho(3, CURTO, "resumo ok", "en\nvil"),
    trecho(4, CURTO, null, ""),
    trecho(5, CURTO, "resumo ok", "pt"),
  ];
  const duros = [
    trecho(1, "x".repeat(5000), "y".repeat(1500)),
    trecho(2, "\u{1F600}".repeat(2000), null),
    // espaços em sequência no ponto do corte: o fim aparado (`trimEnd`) tem de aparecer no resultado
    trecho(3, "palavra   ".repeat(500), "resumo   ".repeat(200)),
  ];
  const um = (trechos: readonly TrechoDaSonda[], pergunta = p, fronteira = f) =>
    chamar(montar, { pergunta, trechos, fronteira });

  let gerada: ValorJson;
  try {
    gerada = fonte.gerarFronteira((n) => Uint8Array.from({ length: n }, (_, i) => i + 1));
  } catch (e) {
    gerada = { erro: e instanceof Error ? e.name : "desconhecido" };
  }

  return {
    mistos: um(mistos),
    longos: um(longos),
    fronteira_forjada: um(forjados),
    numeracao: um(numeracao),
    idioma_e_resumo: um(idiomas),
    corte_duro: um(duros),
    pergunta: {
      no_limite: um([trecho(1, CURTO, null)], "p".repeat(maximo)),
      acima_do_limite: um([trecho(1, CURTO, null)], "p".repeat(maximo + 1)),
      em_branco: um([trecho(1, CURTO, null)], "   "),
    },
    fronteira_malformada: um([trecho(1, CURTO, null)], p, "0123456789abcde"),
    fronteira_gerada: gerada,
    // por último: as chamadas de medição vêm DEPOIS das sondas fixas (a ordem das chamadas é parte do contrato de teste)
    limites_medidos: limitesMedidos(montar),
  };
}

/** Um `sha256` curto por sonda: o hash final não carrega 60 mil caracteres, e a mudança em qualquer sonda muda o resumo dela. */
function resumoDasSondas(fonte: FonteDaVersao): ObjetoJson {
  const resumo: Record<string, ValorJson> = {};
  for (const [nome, valor] of Object.entries(sondasDaMontagem(fonte))) {
    resumo[nome] = createHash("sha256").update(serializar(valor, 0), "utf8").digest("hex");
  }
  return resumo;
}

function exigirLimites(limites: unknown): void {
  exigirObjetoSimples(limites, "limites da montagem");
  for (const valor of Object.values(limites as Record<string, unknown>)) {
    const numeroValido = typeof valor === "number" && Number.isFinite(valor);
    if (!numeroValido && typeof valor !== "string") {
      throw new ErroDeVersaoDeInstrucoes("limite da montagem que não é número nem texto");
    }
  }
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
  exigirLimites(fonte.limitesDaMontagem);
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
    limites_da_montagem: fonte.limitesDaMontagem,
    montagem_das_mensagens: resumoDasSondas(fonte),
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
