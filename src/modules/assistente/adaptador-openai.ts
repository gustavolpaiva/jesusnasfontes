// Adaptador ÚNICO de formato OpenAI-compatível (`POST {baseUrl}/chat/completions`) para a porta de provedor
// (T3.1, ASST-11, D-24, D-37). Só `fetch` nativo: nenhum SDK, nenhuma dependência.
//
// Regras de segurança (`credential-isolation`, `provedor-sem-sandbox`):
// - a chave é lida do ambiente POR NOME, só dentro de `gerar`, e nunca entra em retorno, log, erro nem URL;
// - o erro devolvido carrega só classe e números: nada do corpo do provedor, do pedido ou da chave. Do corpo de erro lê-se UM
//   inteiro (`errors[0].code`), de campo fixo, no máximo 4 KiB, só nos status em que ele pode refinar a classe (AD-06); o resto é
//   descartado sem guardar nem registrar;
// - UMA chamada HTTP por `gerar`, sem retry interno (o laço é decisão do roteador, plano 59);
// - redirecionamento não é seguido (a chave nunca vai a outro destino);
// - nenhum import de `src/lib/env.ts` e nenhuma rota importa este módulo (D-01).

import { registrarErro } from "@/lib/registro";
import { neuronsDe } from "./neurons";
import type {
  ClasseDeErro,
  ErroDaPorta,
  PapelDaMensagem,
  PedidoGerar,
  PortaDeProvedor,
  RespostaGerada,
  Resultado,
  UsoRelatado,
} from "./porta";

export type ConfiguracaoDoAdaptador = {
  id: string;
  // `https://host/caminho`; pode ter marcadores `{NOME_DA_VARIAVEL}` NO CAMINHO, resolvidos do ambiente por nome.
  baseUrl: string;
  // Sem valor padrão: qual modelo serve em pt-BR é medição da Fase 4 (D-37).
  modelo: string;
  nomeDaVariavelDaChave: string;
  timeoutMs: number;
  // Parâmetros extras do corpo SÓ de uma lista fechada de dois booleanos (plano 04-14, T-04-33): nada além disto sai ao provedor.
  // `enableThinking` vira `chat_template_kwargs.enable_thinking`; `rejectIfBusy: true` vira `options.rejectIfBusy`.
  parametrosExtras?: { enableThinking?: boolean; rejectIfBusy?: boolean };
  // Nome do campo do teto de tokens da resposta; ausente é `max_tokens` (o que o adaptador sempre enviou).
  campoDeMaxTokens?: CampoDeMaxTokens;
};

export const CAMPOS_DE_MAX_TOKENS = ["max_tokens", "max_completion_tokens"] as const;
export type CampoDeMaxTokens = (typeof CAMPOS_DE_MAX_TOKENS)[number];

export type DependenciasDoAdaptador = {
  fetch?: typeof fetch;
  ambiente?: Record<string, string | undefined>;
  // Relógio injetável (milissegundos): o 3036 calcula a espera até as 00:00 UTC com ele. Padrão: `Date.now`.
  agora?: () => number;
};

const PAPEIS: ReadonlySet<string> = new Set<PapelDaMensagem>(["system", "user", "assistant"]);
const MARCADOR = /\{([A-Z][A-Z0-9_]*)\}/g;
const VALOR_DE_MARCADOR = /^[A-Za-z0-9_-]{1,128}$/;
// Sem espaço, controle, `/`, `\`, `%`, `?`, `#`, `@` nem aspas: nunca forja cabeçalho nem se esconde em caminho normalizado.
const CHAVE_SEGURA = /^[A-Za-z0-9._~+=:-]+$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const RETRY_APOS_MAXIMO_S = 86_400;

function falha(classe: ClasseDeErro, extra: Omit<ErroDaPorta, "classe"> = {}): Resultado<never> {
  return { ok: false, erro: { classe, ...extra } };
}

// https sempre; http só em loopback (servidor de teste local). Sem credencial na URL, sem consulta, sem
// fragmento, sem marcador no host: o marcador só vale no caminho.
export function baseUrlPermitida(texto: string): boolean {
  if (/\s/.test(texto)) return false;
  const partes = /^(https?):\/\/([^/?#]*)(\/[^?#]*)?$/.exec(texto);
  if (!partes) return false;
  const [, esquema, autoridade = "", caminho = ""] = partes;
  if (autoridade === "" || autoridade.includes("@") || /[{}]/.test(autoridade)) return false;
  // Sem escape percentual (`%31` decodifica no destino e esconde pedaço da chave) e marcador só como SEGMENTO INTEIRO
  // do caminho: dois marcadores adjacentes, ou marcador colado a texto, poderiam juntar a chave a partir de pedaços.
  if (caminho.includes("%")) return false;
  for (const segmento of caminho.split("/")) {
    if (segmento === "." || segmento === "..") return false;
    if (/[{}]/.test(segmento) && !/^\{[A-Z][A-Z0-9_]*\}$/.test(segmento)) return false;
  }
  let url: URL;
  try {
    url = new URL(`${esquema}://${autoridade}${caminho.replace(MARCADOR, "x")}`);
  } catch {
    return false;
  }
  if (url.hostname === "") return false;
  if (esquema === "https") return true;
  return LOOPBACK.has(url.hostname.startsWith("[") ? url.hostname : url.hostname.toLowerCase());
}

// O marcador do caminho só pode nomear um identificador (termina em `_ID`), nunca um segredo: sem isto, um marcador
// apontado para a variável da chave colocaria a chave na URL (achado do Codex, rodada 2).
const NOME_DE_SEGREDO = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|SENHA|CHAVE|CREDENTIAL)/;
export function marcadoresSeguros(baseUrl: string, nomeDaVariavelDaChave: string): boolean {
  for (const m of baseUrl.matchAll(MARCADOR)) {
    const nome = m[1] ?? "";
    if (nome === nomeDaVariavelDaChave || NOME_DE_SEGREDO.test(nome) || !/_ID$/.test(nome))
      return false;
  }
  return true;
}

function resolverBaseUrl(
  baseUrl: string,
  nomeDaVariavelDaChave: string,
  chave: string,
  ambiente: Record<string, string | undefined>,
): string | null {
  if (!baseUrlPermitida(baseUrl) || !marcadoresSeguros(baseUrl, nomeDaVariavelDaChave)) return null;
  let faltou = false;
  const resolvida = baseUrl.replace(MARCADOR, (_inteiro, nome: string) => {
    const valor = ambiente[nome];
    // O valor do marcador também nunca pode ser (nem conter) a chave lida: outra variável com o mesmo segredo a poria na URL.
    if (typeof valor !== "string" || !VALOR_DE_MARCADOR.test(valor) || valor.includes(chave)) {
      faltou = true;
      return "";
    }
    return valor;
  });
  // A URL FINAL também não pode conter a chave: dois marcadores adjacentes podem juntar o segredo a partir de pedaços.
  if (faltou || resolvida.includes(chave)) return null;
  return resolvida.replace(/\/+$/, "");
}

function pedidoBemFormado(p: PedidoGerar): boolean {
  if (!Array.isArray(p.mensagens) || p.mensagens.length === 0) return false;
  for (const m of p.mensagens) {
    if (!m || !PAPEIS.has(m.papel) || typeof m.conteudo !== "string") return false;
  }
  if (!Number.isInteger(p.maxTokens) || p.maxTokens < 1) return false;
  if (!Number.isFinite(p.temperatura) || p.temperatura < 0) return false;
  if (p.semente !== undefined && !Number.isInteger(p.semente)) return false;
  return true;
}

// Códigos de falha de rede que podem ir ao log. Qualquer outro (inclusive o `code` de um AbortSignal.reason do
// chamador, que pode carregar dado pessoal) é descartado: o logger aceita qualquer `[A-Za-z0-9_]{1,32}`.
const CODIGOS_DE_REDE: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CLOSED",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

function registrarFalhaDeRede(erro: unknown): void {
  let codigo: string | undefined;
  for (const c of [erro, (erro as { cause?: unknown } | null)?.cause]) {
    const bruto = (c as { code?: unknown } | null)?.code;
    if (typeof bruto === "string" && CODIGOS_DE_REDE.has(bruto)) {
      codigo = bruto;
      break;
    }
  }
  // Um erro NOSSO, sem a mensagem nem o objeto original: só o rótulo, o código da lista fechada e a classe fixa.
  registrarErro(
    "assistente.adaptador.rede",
    Object.assign(new TypeError("rede"), codigo ? { code: codigo } : {}),
  );
}

function classeDoStatus(status: number): ClasseDeErro {
  if (status === 401 || status === 403) return "autenticacao";
  if (status === 429) return "limite_de_taxa";
  if (status === 404 || status === 410) return "modelo_aposentado";
  if (status === 408) return "timeout";
  if (status >= 500) return "indisponivel";
  // 400, 422 e qualquer outro 4xx/3xx/1xx: o pedido ou a configuração é nossa, não tenta o próximo motor às cegas.
  return "pedido_invalido";
}

// `Retry-After` vale em segundos inteiros ou em data HTTP (RFC 9110, 10.2.3). Ilegível ou passado: sem espera informada.
function retryAposMs(cabecalho: string | null, agora: number = Date.now()): number | undefined {
  if (cabecalho === null) return undefined;
  const texto = cabecalho.trim();
  if (/^\d{1,7}$/.test(texto)) return Math.min(Number(texto), RETRY_APOS_MAXIMO_S) * 1000;
  if (!/GMT$/.test(texto)) return undefined;
  const alvo = Date.parse(texto);
  if (!Number.isFinite(alvo)) return undefined;
  const restante = alvo - agora;
  return restante > 0 ? Math.min(restante, RETRY_APOS_MAXIMO_S * 1000) : undefined;
}

export function inteiroOuNulo(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

/** Tokens do provedor em neurons (a unidade do livro de cota); `null` se faltar um dos lados ou se o modelo não tem preço. */
function unidadesDoUso(
  modelo: string,
  entrada: number | null,
  saida: number | null,
): number | null {
  if (entrada === null || saida === null) return null;
  try {
    return Math.max(1, neuronsDe(modelo, entrada, saida));
  } catch {
    return null;
  }
}

function usoDe(usage: unknown, pedido: PedidoGerar, texto: string, modelo: string): UsoRelatado {
  if (usage !== null && typeof usage === "object") {
    const u = usage as Record<string, unknown>;
    const entrada = inteiroOuNulo(u.prompt_tokens);
    const saida = inteiroOuNulo(u.completion_tokens);
    const total = inteiroOuNulo(u.total_tokens);
    if (entrada !== null || saida !== null || total !== null) {
      return {
        entrada,
        saida,
        total,
        origem: "provedor",
        unidades: unidadesDoUso(modelo, entrada, saida),
      };
    }
  }
  // Sem `usage`: estimativa por caracteres/4, marcada. Nunca se apresenta como número do provedor.
  const chars = pedido.mensagens.reduce((soma, m) => soma + m.conteudo.length, 0);
  const entrada = Math.ceil(chars / 4);
  const saida = Math.ceil(texto.length / 4);
  return { entrada, saida, total: entrada + saida, origem: "estimado" };
}

function fimDe(bruto: unknown): RespostaGerada["fim"] {
  return bruto === "stop" ? "stop" : bruto === "length" ? "length" : "outro";
}

// ---- Corpo de erro do provedor (plano 04-14, AD-06, T-04-31): UM inteiro, de campo fixo ----
//
// Decisão AD-06: o erro 3036 da Cloudflare ("Daily free allocation of 10,000 neurons used up") vira `limite_de_taxa` com
// `retryAposMs` até as 00:00 UTC seguintes (a classe `cota_esgotada` é do livro de cota local e nunca sai deste adaptador); 3040
// ("Capacity temporarily exceeded", também o `rejectIfBusy`) é `limite_de_taxa` transitório, sem espera fixa; 5035 ("Model
// requires Workers Paid plan", 403) é `modelo_aposentado`, não alarme de credencial; 5028 ("Model was deprecated", 410) já é
// `modelo_aposentado` pelo status.
//
// NÃO MEDIDO: o corpo exato do erro do `/ai/v1` (suposição A3 da pesquisa: o envelope `{"success":false,"errors":[{"code":…}]}`
// é o padrão da API da Cloudflare, mas a documentação não o traz para este endpoint). O SP-13 (plano 04-40) o confirma com o
// provedor real; até lá, corpo diferente do suposto só significa "sem código" e vale a classe do status.
//
// A regra "o corpo de erro nunca é lido" existia por segurança (pode ecoar o pedido ou a chave); ler UM inteiro de campo fixo
// e descartar o resto a preserva: leitura limitada a 4 KiB, decisão da classe PELO STATUS antes, o código só REFINA a classe
// dentro do status em que a Cloudflare o emite e nunca cria classe para status que já tem classe de segurança (401 e 403 sem
// código conhecido seguem `autenticacao`). Nenhum texto do corpo é guardado, devolvido ou registrado.
const TETO_DO_CORPO_DE_ERRO = 4096;
// Só nestes status o código pode refinar a classe; nos demais o corpo nem é lido.
const STATUS_COM_CODIGO_LIDO: ReadonlySet<number> = new Set([403, 404, 410, 429]);

async function lerCodigoDoErro(resp: Response): Promise<number | null> {
  const leitor = resp.body?.getReader();
  if (!leitor) return null;
  try {
    const pedacos: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) break;
      total += value.byteLength;
      // Corpo maior que o teto: o JSON ficaria cortado e nada dele é confiável; descarta tudo e cancela o resto.
      if (total > TETO_DO_CORPO_DE_ERRO) return null;
      pedacos.push(value);
    }
    const inteiro = new Uint8Array(total);
    let deslocamento = 0;
    for (const pedaco of pedacos) {
      inteiro.set(pedaco, deslocamento);
      deslocamento += pedaco.byteLength;
    }
    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder().decode(inteiro));
    } catch {
      return null;
    }
    const erros = (json as { errors?: unknown } | null)?.errors;
    const primeiro = Array.isArray(erros) ? (erros[0] as unknown) : undefined;
    const codigo = (primeiro as { code?: unknown } | null | undefined)?.code;
    return typeof codigo === "number" && Number.isInteger(codigo) ? codigo : null;
  } catch {
    // Conexão caiu no meio do corpo, ou o prazo venceu: o código é só um refinamento, vale a classe do status.
    return null;
  } finally {
    await leitor.cancel().catch(() => undefined);
  }
}

// Milissegundos até as 00:00 UTC seguintes (o dia do provedor reinicia lá), no máximo o teto de 24 h do disjuntor.
function msAteMeiaNoiteUtc(agora: number): number | undefined {
  if (!Number.isFinite(agora)) return undefined;
  const data = new Date(agora);
  if (Number.isNaN(data.getTime())) return undefined;
  const proxima = Date.UTC(data.getUTCFullYear(), data.getUTCMonth(), data.getUTCDate() + 1);
  return Math.min(Math.ceil(proxima - agora), RETRY_APOS_MAXIMO_S * 1000);
}

// Classe do erro de um status que não é 2xx. O corpo é lido (no máximo 4 KiB) só onde o código pode refinar, e SEMPRE cancelado.
async function classificarErro(resp: Response, agora: () => number): Promise<ErroDaPorta> {
  const status = resp.status;
  const classe = classeDoStatus(status);
  let codigo: number | null = null;
  if (STATUS_COM_CODIGO_LIDO.has(status)) {
    codigo = await lerCodigoDoErro(resp);
  } else {
    await resp.body?.cancel().catch(() => undefined);
  }
  if (status === 429) {
    // 3036: o reinício é o do dia do provedor, o `Retry-After` (se vier) não o altera. Demais 429 (3040 e sem código): o do provedor.
    const espera =
      codigo === 3036
        ? msAteMeiaNoiteUtc(agora())
        : retryAposMs(resp.headers.get("retry-after"), agora());
    return { classe, http: status, ...(espera === undefined ? {} : { retryAposMs: espera }) };
  }
  if (status === 403 && codigo === 5035) return { classe: "modelo_aposentado", http: status };
  return { classe, http: status };
}

// ---- Partes compartilhadas com o adaptador de embeddings (`adaptador-embeddings.ts`): a lógica de chave, URL, rede e erro mora AQUI ----

export type DestinoPreparado = { chave: string; destino: string };

// Chave lida do ambiente POR NOME, URL resolvida e conferida, e nada de segredo em URL nem em modelo. `caminho` começa com `/`.
export function prepararDestino(
  config: { baseUrl: string; modelo: string; nomeDaVariavelDaChave: string },
  caminho: string,
  ambiente: Record<string, string | undefined>,
): Resultado<DestinoPreparado> {
  const chave = ambiente[config.nomeDaVariavelDaChave];
  if (typeof chave !== "string" || chave === "" || !CHAVE_SEGURA.test(chave))
    return falha("autenticacao");

  const base = resolverBaseUrl(config.baseUrl, config.nomeDaVariavelDaChave, chave, ambiente);
  if (base === null) return falha("pedido_invalido");

  // Endpoint completo, normalizado como o `fetch` o veria; a chave não pode estar nele e é ESTA URL que vai à rede.
  let destino: string;
  try {
    destino = new URL(`${base}${caminho}`).href;
  } catch {
    return falha("pedido_invalido");
  }
  if (destino.includes(chave) || config.modelo.includes(chave)) return falha("pedido_invalido");
  return { ok: true, valor: { chave, destino } };
}

// UMA chamada HTTP POST com JSON, sem retry, sem seguir redirecionamento, com prazo e sinal do chamador. Devolve o texto do corpo
// de um 2xx, ou o erro já classificado (status, falha de rede, prazo, cancelamento).
export async function postarJson(opcoes: {
  destino: string;
  chave: string;
  corpo: unknown;
  timeoutMs: number;
  sinal: AbortSignal;
  fetch?: typeof fetch;
  agora?: () => number;
}): Promise<Resultado<{ texto: string; http: number }>> {
  const limite = AbortSignal.timeout(opcoes.timeoutMs);
  const sinal = AbortSignal.any([opcoes.sinal, limite]);
  try {
    const resp = await (opcoes.fetch ?? fetch)(opcoes.destino, {
      method: "POST",
      headers: {
        authorization: `Bearer ${opcoes.chave}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(opcoes.corpo),
      signal: sinal,
      redirect: "error",
    });
    if (!resp.ok) {
      return { ok: false, erro: await classificarErro(resp, opcoes.agora ?? Date.now) };
    }
    return { ok: true, valor: { texto: await resp.text(), http: resp.status } };
  } catch (erro) {
    if (limite.aborted) return falha("timeout");
    // Cancelamento do chamador: o motivo é dele e pode carregar dado pessoal; nada vai ao log.
    if (opcoes.sinal.aborted) return falha("indisponivel");
    registrarFalhaDeRede(erro);
    return falha("indisponivel");
  }
}

// Corpo do pedido de chat: só o que foi configurado. Sem a configuração nova é byte a byte o de antes.
function montarCorpoDeChat(
  config: ConfiguracaoDoAdaptador,
  pedido: PedidoGerar,
): Record<string, unknown> {
  const campoDoTeto: CampoDeMaxTokens =
    config.campoDeMaxTokens === "max_completion_tokens" ? "max_completion_tokens" : "max_tokens";
  const extras = config.parametrosExtras;
  const raciocinio = extras?.enableThinking;
  return {
    model: config.modelo,
    messages: pedido.mensagens.map((m) => ({ role: m.papel, content: m.conteudo })),
    [campoDoTeto]: pedido.maxTokens,
    temperature: pedido.temperatura,
    ...(pedido.semente === undefined ? {} : { seed: pedido.semente }),
    // Lista fechada: só booleanos de verdade, só estes dois campos. `rejectIfBusy: false` é o padrão do provedor e não é enviado.
    ...(typeof raciocinio === "boolean"
      ? { chat_template_kwargs: { enable_thinking: raciocinio } }
      : {}),
    ...(extras?.rejectIfBusy === true ? { options: { rejectIfBusy: true } } : {}),
    stream: false,
  };
}

export function criarAdaptadorOpenAi(
  config: ConfiguracaoDoAdaptador,
  deps: DependenciasDoAdaptador = {},
): PortaDeProvedor {
  return {
    id: config.id,
    async gerar(pedido: PedidoGerar): Promise<Resultado<RespostaGerada>> {
      // Leitura preguiçosa: o ambiente só é consultado aqui, a cada chamada.
      const ambiente = deps.ambiente ?? process.env;

      if (!pedidoBemFormado(pedido)) return falha("pedido_invalido");

      const alvo = prepararDestino(config, "/chat/completions", ambiente);
      if (!alvo.ok) return alvo;
      const { chave, destino } = alvo.valor;

      const enviado = await postarJson({
        destino,
        chave,
        corpo: montarCorpoDeChat(config, pedido),
        timeoutMs: config.timeoutMs,
        sinal: pedido.sinal,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
        ...(deps.agora ? { agora: deps.agora } : {}),
      });
      if (!enviado.ok) return enviado;
      const { texto, http } = enviado.valor;

      let json: unknown;
      try {
        json = JSON.parse(texto);
      } catch {
        return falha("resposta_invalida", { http });
      }
      const escolha = (json as { choices?: unknown } | null)?.choices;
      const primeira = Array.isArray(escolha)
        ? (escolha[0] as Record<string, unknown> | null | undefined)
        : undefined;
      const conteudo = (primeira?.message as { content?: unknown } | null | undefined)?.content;
      // `content: null` (o schema do GLM o permite; com raciocínio ligado o modelo gasta o teto pensando) é falha do motor:
      // `resposta_invalida`, sem repetir aqui (o laço é do roteador, que não repete `resposta_invalida`).
      if (typeof conteudo !== "string") return falha("resposta_invalida", { http });
      const valor: RespostaGerada = {
        texto: conteudo,
        fim: fimDe(primeira?.finish_reason),
        uso: usoDe((json as { usage?: unknown }).usage, pedido, conteudo, config.modelo),
        modelo: config.modelo,
      };
      // Texto do modelo é dado não confiável: se QUALQUER parte do retorno serializado contém a chave (eco no conteúdo,
      // ou número de `usage` igual a ela), a resposta é descartada sem registrar o conteúdo.
      if (JSON.stringify(valor).includes(chave)) return falha("resposta_invalida", { http });
      return { ok: true, valor };
    },
  };
}
