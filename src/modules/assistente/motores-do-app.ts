// Composição real dos motores do Assistente por configuração (plano 04-12a, ASST-01, D-24, D-37, AD-08).
//
// `ASSISTENTE_MOTORES` (lista JSON, lida por `lerMotores`) vira o trio que o orquestrador recebe como dependência: a ordem dos
// motores, uma porta de provedor por motor e o modelo de cada um. Ausente, vazia ou `desligado`, a composição é vazia e o
// Assistente fica fechado (D-01, AD-02). Nenhuma chamada a provedor acontece aqui: a porta só fala quando `gerar` é chamada.
//
// Regras de segurança (`credential-isolation`, `provedor-sem-sandbox`):
// - a chave é referida SÓ por nome (`CLOUDFLARE_API_TOKEN`) e lida só dentro de `gerar`, pelo adaptador; este arquivo nunca
//   a lê, não a devolve, não a põe em erro nem em saída, e não escreve em log algum (quem chama registra contexto e classe);
// - o nome da variável da chave que a configuração declara tem de ser o do provedor da Fase 4: sem esta trava, um valor de
//   `ASSISTENTE_MOTORES` apontando `nomeDaVariavelDaChave` para outra variável do ambiente mandaria ESSE segredo como
//   `Authorization: Bearer` ao destino da `baseUrl`;
// - modelo sem linha em `TABELA_DE_NEURONS` FALHA ao compor (`ModeloSemPrecoError`): um motor sem preço não conta cota em
//   silêncio (plano 04-08);
// - o erro de configuração lista só o caminho do campo, nunca o valor lido (`lerMotores`).
//
// Embeddings (plano 04-26a, ASST-04, D-37): o campo opcional `embeddings` (modelo e dimensão 1.024) do MESMO motor vira a porta de
// embeddings, com o `baseUrl`, o prazo e a chave (por nome, a do motor) do motor que o declara. Sem o campo a composição devolve
// `embeddings: null` e a recuperação do app é só lexical, DECLARADA (`vetorIndisponivel`, em `perguntar-do-app.ts`). O modelo de
// embeddings sem linha em `TABELA_DE_NEURONS` falha ao compor (`ModeloSemPrecoError`), como o de chat; dimensão diferente de 1.024 é erro
// de leitura; dois motores com `embeddings` falham (o banco guarda vetores de UM modelo, e duas fontes do espaço vetorial seriam escolha
// silenciosa).
//
// O loopback http (servidor fictício do e2e e dos testes de integração, AD-08) só é aceito quando `JNF_E2E === "1"` E
// `VERCEL_ENV` NÃO existe. Por que `VERCEL_ENV`: a Vercel a define sempre (`production`, `preview` ou `development`), em todo
// build e em toda execução; a máquina de desenvolvimento e o e2e local não. Assim, um `JNF_E2E=1` esquecido (ou plantado) no
// ambiente da Vercel não abre a porta do motor falso: a regra não depende de quem escreveu o marcador, depende de a plataforma
// de produção existir ou não. Qualquer valor de `VERCEL_ENV`, até a string vazia, fecha a porta.

import { criarAdaptadorDeEmbeddings } from "./adaptador-embeddings";
import { criarAdaptadorOpenAi } from "./adaptador-openai";
import { type ConfiguracaoDoMotor, lerMotores } from "./motores";
import { neuronsDe } from "./neurons";
import type { PortaDeProvedor } from "./porta";
import type { PortaDeEmbeddings } from "./porta-embeddings";

// Única variável de chave do provedor real da Fase 4 (D-37: Cloudflare Workers AI, sem reserva).
const NOME_DA_VARIAVEL_DA_CHAVE_DO_PROVEDOR = "CLOUDFLARE_API_TOKEN";

export type PortasDoApp = {
  /** Ids dos motores na ORDEM da configuração (a ordem de tentativa do roteador). */
  motores: string[];
  portas: Record<string, PortaDeProvedor>;
  /** Modelo de cada motor, por id (o orquestrador estima as unidades de cota por ele). */
  modelos: Record<string, string>;
  /**
   * A porta de embeddings do motor que declara `embeddings`; `null` quando nenhum motor declara (recuperação só lexical). Ausente só na
   * composição VAZIA (nenhum motor: o Assistente está fechado e não há o que compor), que continua exatamente `{ motores: [], portas: {},
   * modelos: {} }`.
   */
  embeddings?: PortaDeEmbeddings | null;
  /**
   * A descrição desta MESMA configuração para a versão de instruções (a versão descreve exatamente o que foi composto: uma leitura só do
   * ambiente). Ausente só na composição vazia.
   */
  descricao?: DescricaoDosMotores;
};

/**
 * O que a versão de instruções precisa saber da configuração (plano 04-26a): o motor e o modelo PRIMEIROS (os do atestado), os
 * parâmetros que mudam o comportamento (nunca URL com id de conta, nunca o nome da variável da chave), os motores seguintes da cadeia e
 * os embeddings. Tudo JSON simples, em ordem estável (a ordem de uma lista conta no hash).
 */
export type ParametrosDoMotor = {
  timeoutMs: number;
  enableThinking: boolean | null;
  rejectIfBusy: boolean | null;
  campoDeMaxTokens: string | null;
};

export type DescricaoDosMotores = {
  motor: string;
  modelo: string;
  parametrosDoMotor: ParametrosDoMotor & {
    motoresSeguintes: { motor: string; modelo: string; parametros: ParametrosDoMotor }[];
  };
  /** `motor` é QUEM responde pelos embeddings: o prazo e o provedor contabilizado são dele, então entram no hash. */
  embeddings: { motor: string; modelo: string; dimensao: number } | null;
};

/** Lê e valida TODA a configuração (tudo ou nada): é o único caminho de leitura da composição e da descrição que alimenta a versão. */
function lerConfiguracaoValidada(
  ambiente: Record<string, string | undefined>,
): ConfiguracaoDoMotor[] {
  const aceitarLoopbackHttp = ambiente.JNF_E2E === "1" && ambiente.VERCEL_ENV === undefined;
  const configuracoes = lerMotores(ambiente, { aceitarLoopbackHttp });
  for (const config of configuracoes) {
    if (config.nomeDaVariavelDaChave !== NOME_DA_VARIAVEL_DA_CHAVE_DO_PROVEDOR) {
      throw new Error("ASSISTENTE_MOTORES inválida: nomeDaVariavelDaChave");
    }
    // Só o preço é conferido (zero tokens): lança `ModeloSemPrecoError` se o modelo não tem linha na tabela.
    neuronsDe(config.modelo, 0, 0);
    if (config.embeddings !== undefined) neuronsDe(config.embeddings.modelo, 0, 0);
  }
  if (configuracoes.filter((c) => c.embeddings !== undefined).length > 1) {
    throw new Error("ASSISTENTE_MOTORES inválida: embeddings");
  }
  return configuracoes;
}

const parametrosDe = (c: ConfiguracaoDoMotor): ParametrosDoMotor => ({
  timeoutMs: c.timeoutMs,
  enableThinking: c.parametrosExtras?.enableThinking ?? null,
  rejectIfBusy: c.parametrosExtras?.rejectIfBusy ?? null,
  campoDeMaxTokens: c.campoDeMaxTokens ?? null,
});

/** A descrição da configuração já validada para a versão de instruções (a lista não é vazia). */
function descreverConfiguracao(
  configuracoes: readonly [ConfiguracaoDoMotor, ...ConfiguracaoDoMotor[]],
): DescricaoDosMotores {
  const [primeiro, ...seguintes] = configuracoes;
  const dono = configuracoes.find((c) => c.embeddings !== undefined);
  const embeddings = dono?.embeddings;
  return {
    motor: primeiro.id,
    modelo: primeiro.modelo,
    parametrosDoMotor: {
      ...parametrosDe(primeiro),
      motoresSeguintes: seguintes.map((c) => ({
        motor: c.id,
        modelo: c.modelo,
        parametros: parametrosDe(c),
      })),
    },
    embeddings:
      dono === undefined || embeddings === undefined
        ? null
        : { motor: dono.id, modelo: embeddings.modelo, dimensao: embeddings.dimensao },
  };
}

export function montarPortasDoApp(
  ambiente: Record<string, string | undefined> = process.env,
): PortasDoApp {
  // Valida todos antes de criar qualquer porta: a composição é tudo ou nada.
  const configuracoes = lerConfiguracaoValidada(ambiente);
  const [primeiro, ...resto] = configuracoes;
  if (primeiro === undefined) return { motores: [], portas: {}, modelos: {} };

  const motores: string[] = [];
  const portas: Record<string, PortaDeProvedor> = {};
  const modelos: Record<string, string> = {};
  let embeddings: PortaDeEmbeddings | null = null;

  for (const config of configuracoes) {
    motores.push(config.id);
    portas[config.id] = criarAdaptadorOpenAi(config, { ambiente });
    modelos[config.id] = config.modelo;
    if (config.embeddings !== undefined) {
      // O MESMO motor: o mesmo id, o mesmo endereço, o mesmo prazo e a mesma chave (por nome, lida só dentro de `embutir`).
      embeddings = criarAdaptadorDeEmbeddings(
        {
          id: config.id,
          baseUrl: config.baseUrl,
          modelo: config.embeddings.modelo,
          nomeDaVariavelDaChave: config.nomeDaVariavelDaChave,
          timeoutMs: config.timeoutMs,
          dimensao: config.embeddings.dimensao,
        },
        { ambiente },
      );
    }
  }
  return {
    motores,
    portas,
    modelos,
    embeddings,
    descricao: descreverConfiguracao([primeiro, ...resto]),
  };
}
