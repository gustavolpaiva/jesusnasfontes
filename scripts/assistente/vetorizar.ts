// Passo de carga que gera os vetores do Acervo (plano 04-19, ASST-04, AD-04, T-04-49 a T-04-51).
// Escreve só em `acervo.assistente_vetor` como `jnf_carga`. Idempotente por (paragrafo_id, modelo) e
// `texto_sha256`. Lotes de no máximo 32, cada um numa transação: falha no meio nunca deixa vetor pela
// metade. Retomável: a próxima execução continua de onde o teto ou o provedor parou.
//
// Limitação (D-26): o consumo NÃO entra no livro de cota — o papel de carga não tem privilégio nele.
// Por isso o teto por execução (padrão 3.000 neurons, cerca de 30% do dia grátis) e a execução fora
// do horário de perguntas. A chave do provedor entra só por NOME no ambiente do processo; este
// arquivo nunca imprime valor de chave, URL de conexão nem texto de parágrafo.

import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { decidirAmbiente } from "../../src/db/ambiente";
import { sanitizarErroDeBanco } from "../../src/db/erro-banco";
import { urlDoPapel } from "../../src/db/url";
import { registrarErro } from "../../src/lib/registro";
import { criarAdaptadorDeEmbeddings } from "../../src/modules/assistente/adaptador-embeddings";
import { lerMotores } from "../../src/modules/assistente/motores";
import { neuronsDe } from "../../src/modules/assistente/neurons";
import {
  DIMENSAO_DO_BGE_M3,
  entradaEstimada,
  MAXIMO_DE_TEXTOS_POR_LOTE,
  type PortaDeEmbeddings,
} from "../../src/modules/assistente/porta-embeddings";

export const TETO_DE_NEURONS_PADRAO = 3_000;
export const TETO_DE_NEURONS_MAXIMO = 10_000;
export const TAMANHO_DO_LOTE_PADRAO = 32;
export const CHAVE_DA_TRAVA = "jnf-carga-assistente-vetor";
/** bge-m3 recusa texto acima de 8.192 tokens. A estimativa caracteres/4 NÃO pula permanente:
 * só isola o parágrafo em lote próprio. Recusa DEFINITIVA por tamanho exige sinal específico:
 * 400/422 do serviço E medição evidentemente acima do limite real — palavras, ou estimativa
 * conservadora de tokens (palavras * 1.5, para cima), só para decidir a recusa quando o
 * serviço já devolveu 400/422 num lote de um texto isolado. Qualquer outro 400/422
 * (configuração, baseUrl, pedido malformado, parágrafo curto) interrompe com
 * `parouPor: "provedor"` (saída 3), sem varrer a fila. */
export const LIMITE_DE_TOKENS_DO_MODELO = 8_192;
/** Limite inferior conservador: cada palavra conta 1,5 token (bge-m3 no português). */
const FATOR_CONSERVADOR_DE_TOKENS = 1.5;

export type ParouPor = "completo" | "teto" | "provedor";

export type ResultadoDaVetorizacao = {
  considerados: number;
  gravados: number;
  pulados: number;
  descartados: number;
  neuronsUsados: number;
  restantes: number;
  parouPor: ParouPor;
  /** Identificadores dos parágrafos recusados por tamanho; nunca o texto. */
  idsPulados?: readonly string[];
};

/** Limite inferior de tokens: uma palavra (espaço) é no mínimo um token. Não é caracteres/4. */
function tokensMinimosDoTexto(texto: string): number {
  return texto
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0).length;
}

/** Estimativa conservadora (palavras * 1.5, para cima). Só alimenta o sinal de recusa
 * definitiva depois de 400/422; nunca pula permanente sozinha. */
function tokensConservadoresDoTexto(texto: string): number {
  return Math.ceil(tokensMinimosDoTexto(texto) * FATOR_CONSERVADOR_DE_TOKENS);
}

/** Recusa definitiva por tamanho: 400/422 do serviço E texto evidentemente acima do limite real
 * (palavras * 1.5, para cima). `pedido_invalido` sozinho não basta (baseUrl, modelo, pedido
 * malformado também usam essa classe). */
export function eRecusaDefinitivaPorTamanho(
  erro: {
    readonly classe: string;
    readonly http?: number;
  },
  textos: readonly string[],
): boolean {
  if (erro.classe !== "pedido_invalido") return false;
  if (erro.http !== 400 && erro.http !== 422) return false;
  return textos.some((t) => tokensConservadoresDoTexto(t) > LIMITE_DE_TOKENS_DO_MODELO);
}

export type OpcoesDeVetorizar = {
  porta: PortaDeEmbeddings;
  modelo: string;
  abrirBanco: () => Promise<pg.Client>;
  tetoDeNeurons?: number;
  tamanhoDoLote?: number;
  estimarNeurons?: (modelo: string, tokensDeEntrada: number) => number;
};

export type ItemDeVetorizacao = { id: string; texto: string; fonte_id: string };
type Elegivel = ItemDeVetorizacao & { sha: string };

/** Estimativa caracteres/4 só agrupa: texto acima do teto vai sozinho, nunca sai da fila. */
export function montarLotesDeVetorizacao<T extends ItemDeVetorizacao>(
  itens: readonly T[],
  tamanhoDoLote: number,
): T[][] {
  const teto = Math.max(1, Math.min(MAXIMO_DE_TEXTOS_POR_LOTE, tamanhoDoLote));
  const lotes: T[][] = [];
  let corrente: T[] = [];
  for (const item of itens) {
    if (entradaEstimada([item.texto]) > LIMITE_DE_TOKENS_DO_MODELO) {
      if (corrente.length > 0) {
        lotes.push(corrente);
        corrente = [];
      }
      lotes.push([item]);
      continue;
    }
    if (corrente.length >= teto) {
      lotes.push(corrente);
      corrente = [];
    }
    corrente.push(item);
  }
  if (corrente.length > 0) lotes.push(corrente);
  return lotes;
}

const shaDoTexto = (texto: string): string =>
  createHash("sha256").update(texto, "utf8").digest("hex");

function literalDeHalfvec(vetor: readonly number[]): string | null {
  if (vetor.length !== DIMENSAO_DO_BGE_M3) return null;
  let soma = 0;
  const partes: string[] = [];
  for (const x of vetor) {
    if (typeof x !== "number" || !Number.isFinite(x)) return null;
    soma += x * x;
    partes.push(Object.is(x, -0) ? "0" : String(x));
  }
  if (!(soma > 0) || !Number.isFinite(soma)) return null;
  return `[${partes.join(",")}]`;
}

function neuronsDoLote(
  uso: { entrada: number | null; origem: "provedor" | "estimado" },
  textos: readonly string[],
  modelo: string,
  estimar: (modelo: string, tokensDeEntrada: number) => number,
): number {
  const tokens =
    uso.origem === "provedor" && uso.entrada !== null ? uso.entrada : entradaEstimada(textos);
  return estimar(modelo, tokens);
}

async function selecionarElegiveis(cliente: pg.Client, modelo: string): Promise<Elegivel[]> {
  const r = await cliente.query<{
    id: string;
    texto: string;
    fonte_id: string;
    sha_gravado: string | null;
  }>(
    `select p.id, p.texto, f.id::text as fonte_id, v.texto_sha256 as sha_gravado
       from acervo.fonte_paragrafo p
       join acervo.fonte_secao s on s.id = p.secao_id
       join acervo.fonte f on f.id = s.fonte_id
       left join acervo.assistente_vetor v
         on v.paragrafo_id = p.id and v.modelo = $1
      where f.publicada and f.tipo_texto = 'integral'
      order by p.id`,
    [modelo],
  );
  const saida: Elegivel[] = [];
  for (const linha of r.rows) {
    const sha = shaDoTexto(linha.texto);
    if (linha.sha_gravado !== sha) {
      saida.push({
        id: linha.id,
        texto: `${linha.texto}`,
        fonte_id: linha.fonte_id,
        sha,
      });
    }
  }
  return saida;
}

async function gravarLote(
  cliente: pg.Client,
  modelo: string,
  itens: readonly Elegivel[],
  vetores: readonly number[][],
): Promise<{ gravados: number; descartados: number } | null> {
  if (itens.length !== vetores.length) return null;
  const literais: string[] = [];
  for (const vetor of vetores) {
    const literal = literalDeHalfvec(vetor);
    if (literal === null) return null;
    literais.push(literal);
  }
  await cliente.query("begin");
  try {
    await cliente.query("set local lock_timeout = '120s'");
    await cliente.query("select pg_advisory_xact_lock(hashtext($1))", [CHAVE_DA_TRAVA]);
    await cliente.query("set local lock_timeout = 0");
    let gravados = 0;
    let descartados = 0;
    for (const [i, item] of itens.entries()) {
      const relido = await cliente.query<{ texto: string }>(
        "select texto from acervo.fonte_paragrafo where id = $1 for update",
        [item.id],
      );
      const atual = relido.rows[0];
      if (atual === undefined || shaDoTexto(atual.texto) !== item.sha) {
        descartados += 1;
        continue;
      }
      await cliente.query(
        `insert into acervo.assistente_vetor
           (paragrafo_id, fonte_id, modelo, dim, texto_sha256, v)
         values ($1, $2::uuid, $3, $4, $5, $6::public.halfvec)
         on conflict (paragrafo_id, modelo) do update
           set fonte_id = excluded.fonte_id,
               dim = excluded.dim,
               texto_sha256 = excluded.texto_sha256,
               v = excluded.v,
               atualizado_em = now()
         where acervo.assistente_vetor.texto_sha256 is distinct from excluded.texto_sha256`,
        [item.id, item.fonte_id, modelo, DIMENSAO_DO_BGE_M3, item.sha, literais[i]],
      );
      gravados += 1;
    }
    await cliente.query("commit");
    return { gravados, descartados };
  } catch (erro) {
    await cliente.query("rollback").catch(() => {});
    throw sanitizarErroDeBanco(erro);
  }
}

export async function vetorizarAcervo(opcoes: OpcoesDeVetorizar): Promise<ResultadoDaVetorizacao> {
  const teto = opcoes.tetoDeNeurons ?? TETO_DE_NEURONS_PADRAO;
  const tamanhoDoLote = Math.min(
    MAXIMO_DE_TEXTOS_POR_LOTE,
    Math.max(1, opcoes.tamanhoDoLote ?? TAMANHO_DO_LOTE_PADRAO),
  );
  const estimar = opcoes.estimarNeurons ?? ((modelo, tokens) => neuronsDe(modelo, tokens, 0));
  const cliente = await opcoes.abrirBanco();
  let gravados = 0;
  let pulados = 0;
  let descartados = 0;
  let neuronsUsados = 0;
  let parouPor: ParouPor = "completo";
  let considerados = 0;
  const idsPulados: string[] = [];
  try {
    const elegiveis = await selecionarElegiveis(cliente, opcoes.modelo);
    considerados = elegiveis.length;
    const fila: Elegivel[][] = montarLotesDeVetorizacao(elegiveis, tamanhoDoLote);
    const totalNaFila = fila.reduce((n, lote) => n + lote.length, 0);
    const sinal = new AbortController().signal;
    let processados = 0;
    while (fila.length > 0) {
      if (neuronsUsados >= teto) {
        parouPor = "teto";
        break;
      }
      const lote = fila.shift();
      if (lote === undefined) break;
      const textosDoProximo = lote.map((item) => item.texto);
      const estimadoDoProximo = estimar(opcoes.modelo, entradaEstimada(textosDoProximo));
      const saldo = teto - neuronsUsados;
      if (estimadoDoProximo > saldo) {
        if (lote.length > 1) {
          const primeiro = lote[0];
          const resto = lote.slice(1);
          if (primeiro !== undefined) {
            if (resto.length > 0) fila.unshift(resto);
            fila.unshift([primeiro]);
          }
          continue;
        }
        parouPor = "teto";
        break;
      }
      const embutido = await opcoes.porta.embutir(textosDoProximo, sinal);
      if (!embutido.ok) {
        if (eRecusaDefinitivaPorTamanho(embutido.erro, textosDoProximo)) {
          if (lote.length === 1) {
            const item = lote[0];
            if (item !== undefined) {
              pulados += 1;
              idsPulados.push(item.id);
              processados += 1;
            }
            continue;
          }
          fila.unshift(...lote.map((item) => [item]));
          continue;
        }
        parouPor = "provedor";
        break;
      }
      const gravacao = await gravarLote(cliente, opcoes.modelo, lote, embutido.valor.vetores);
      if (gravacao === null) {
        parouPor = "provedor";
        break;
      }
      gravados += gravacao.gravados;
      descartados += gravacao.descartados;
      processados += lote.length;
      neuronsUsados += neuronsDoLote(embutido.valor.uso, textosDoProximo, opcoes.modelo, estimar);
      if (neuronsUsados >= teto && processados < totalNaFila) {
        parouPor = "teto";
        break;
      }
    }
    return {
      considerados,
      gravados,
      pulados,
      descartados,
      neuronsUsados,
      restantes: considerados - gravados - pulados - descartados,
      parouPor,
      idsPulados,
    };
  } finally {
    await cliente.end().catch(() => {});
  }
}

export const MODELO_DE_EMBEDDINGS = "@cf/baai/bge-m3";
const NOME_DA_VARIAVEL_DA_CHAVE = "CLOUDFLARE_API_TOKEN";

export const USO = "Uso: vetorizar [--teto-de-neurons N] [--lote N]";
export const MSG_PULADO_SEM_CREDENCIAL = "pulado: sem credencial do provedor";
export const MSG_SEM_EMBEDDINGS = "configuração do motor de embeddings ausente";

export class ErroVetorizar extends Error {
  override name = "ErroVetorizar";
}

export type OpcoesDaCli = { tetoDeNeurons: number; tamanhoDoLote: number };
export type Saida = { codigo: 0 | 1 | 2 | 3; stdout?: string; stderr?: string };

export type DependenciasDaCli = {
  ambiente?: Record<string, string | undefined>;
  vercelEnv?: string | undefined;
  abrirBanco?: () => Promise<pg.Client>;
  porta?: PortaDeEmbeddings;
  vetorizar?: (opcoes: OpcoesDeVetorizar) => Promise<ResultadoDaVetorizacao>;
};

export function lerOpcoes(argv: readonly string[]): OpcoesDaCli {
  let tetoDeNeurons = TETO_DE_NEURONS_PADRAO;
  let tamanhoDoLote = TAMANHO_DO_LOTE_PADRAO;
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const valor = argv[i + 1];
    if (flag === "--teto-de-neurons") {
      const n = Number(valor);
      if (!Number.isInteger(n) || n < 1 || n > TETO_DE_NEURONS_MAXIMO) throw new ErroVetorizar(USO);
      tetoDeNeurons = n;
      i += 1;
      continue;
    }
    if (flag === "--lote") {
      const n = Number(valor);
      if (!Number.isInteger(n) || n < 1 || n > MAXIMO_DE_TEXTOS_POR_LOTE)
        throw new ErroVetorizar(USO);
      tamanhoDoLote = n;
      i += 1;
      continue;
    }
    throw new ErroVetorizar(USO);
  }
  return { tetoDeNeurons, tamanhoDoLote };
}

export function codigoDeSaida(r: ResultadoDaVetorizacao): 0 | 3 {
  return r.parouPor === "provedor" ? 3 : 0;
}

async function abrirCargaPadrao(): Promise<pg.Client> {
  let url: string;
  try {
    url = urlDoPapel("carga", { agrupada: false });
  } catch (erro) {
    throw new ErroVetorizar(erro instanceof Error ? erro.message : "ambiente do banco inválido");
  }
  const cliente = new pg.Client({ connectionString: url });
  try {
    await cliente.connect();
  } catch (erro) {
    await cliente.end().catch(() => {});
    throw sanitizarErroDeBanco(erro);
  }
  return cliente;
}

function montarPortaDeEmbeddings(ambiente: Record<string, string | undefined>): PortaDeEmbeddings {
  const aceitarLoopbackHttp = ambiente.JNF_E2E === "1" && ambiente.VERCEL_ENV === undefined;
  const motores = lerMotores(ambiente, { aceitarLoopbackHttp });
  if (motores.length === 0) throw new ErroVetorizar(MSG_SEM_EMBEDDINGS);
  const motor = motores[0];
  if (motor === undefined || motor.nomeDaVariavelDaChave !== NOME_DA_VARIAVEL_DA_CHAVE) {
    throw new ErroVetorizar("ASSISTENTE_MOTORES inválida: nomeDaVariavelDaChave");
  }
  neuronsDe(MODELO_DE_EMBEDDINGS, 0, 0);
  return criarAdaptadorDeEmbeddings(
    {
      id: "embeddings",
      baseUrl: motor.baseUrl,
      modelo: MODELO_DE_EMBEDDINGS,
      nomeDaVariavelDaChave: motor.nomeDaVariavelDaChave,
      timeoutMs: motor.timeoutMs,
      dimensao: DIMENSAO_DO_BGE_M3,
    },
    { ambiente },
  );
}

function rotuloDoResultado(r: ResultadoDaVetorizacao): string {
  const base = `vetorizar: considerados=${r.considerados} gravados=${r.gravados} pulados=${r.pulados} descartados=${r.descartados} neurons=${r.neuronsUsados} restantes=${r.restantes} parou=${r.parouPor}`;
  const ids = r.idsPulados ?? [];
  if (ids.length === 0) return base;
  return `${base} recusadosPorTamanho=${ids.length} ids=${ids.join(",")}`;
}

export async function executar(
  argv: readonly string[],
  deps: DependenciasDaCli = {},
): Promise<Saida> {
  const ambiente = deps.ambiente ?? process.env;
  const vercelEnv = deps.vercelEnv !== undefined ? deps.vercelEnv : ambiente.VERCEL_ENV;
  try {
    const opcoes = lerOpcoes(argv);
    const chave = ambiente[NOME_DA_VARIAVEL_DA_CHAVE];
    if (chave === undefined || chave.trim() === "") {
      return { codigo: 0, stdout: MSG_PULADO_SEM_CREDENCIAL };
    }
    const porta = deps.porta ?? montarPortaDeEmbeddings(ambiente);
    const abrirComAmbiente = async (): Promise<pg.Client> => {
      const c = await (deps.abrirBanco ?? abrirCargaPadrao)();
      try {
        const amb = await c.query<{ nome: string }>("select nome from acervo.ambiente");
        if (amb.rows.length !== 1 || !amb.rows[0]) {
          throw new ErroVetorizar("marcador de ambiente ausente no banco: rode as migrações");
        }
        decidirAmbiente(amb.rows[0].nome, vercelEnv);
        return c;
      } catch (erro) {
        await c.end().catch(() => {});
        throw erro;
      }
    };
    const vetorizar = deps.vetorizar ?? vetorizarAcervo;
    const r = await vetorizar({
      porta,
      modelo: MODELO_DE_EMBEDDINGS,
      abrirBanco: abrirComAmbiente,
      tetoDeNeurons: opcoes.tetoDeNeurons,
      tamanhoDoLote: opcoes.tamanhoDoLote,
    });
    return { codigo: codigoDeSaida(r), stdout: rotuloDoResultado(r) };
  } catch (erro) {
    if (erro instanceof ErroVetorizar) {
      return { codigo: erro.message === USO ? 2 : 1, stderr: erro.message };
    }
    if (erro instanceof Error && erro.name === "AmbienteRecusado") {
      return { codigo: 1, stderr: erro.message };
    }
    registrarErro("assistente-vetorizar", erro);
    return { codigo: 1, stderr: "falha ao vetorizar" };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  executar(process.argv.slice(2)).then((s) => {
    if (s.stdout) console.log(s.stdout);
    if (s.stderr) console.error(s.stderr);
    process.exit(s.codigo);
  });
}
