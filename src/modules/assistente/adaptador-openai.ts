// Adaptador ÚNICO de formato OpenAI-compatível (`POST {baseUrl}/chat/completions`) para a porta de provedor
// (T3.1, ASST-11, D-24, D-37). Só `fetch` nativo: nenhum SDK, nenhuma dependência.
//
// Regras de segurança (`credential-isolation`, `provedor-sem-sandbox`):
// - a chave é lida do ambiente POR NOME, só dentro de `gerar`, e nunca entra em retorno, log, erro nem URL;
// - o erro devolvido carrega só classe e números: nada do corpo do provedor, do pedido ou da chave;
// - UMA chamada HTTP por `gerar`, sem retry interno (o laço é decisão do roteador, plano 59);
// - redirecionamento não é seguido (a chave nunca vai a outro destino);
// - nenhum import de `src/lib/env.ts` e nenhuma rota importa este módulo (D-01).

import { registrarErro } from "@/lib/registro";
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
};

export type DependenciasDoAdaptador = {
  fetch?: typeof fetch;
  ambiente?: Record<string, string | undefined>;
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

function inteiroOuNulo(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

function usoDe(usage: unknown, pedido: PedidoGerar, texto: string): UsoRelatado {
  if (usage !== null && typeof usage === "object") {
    const u = usage as Record<string, unknown>;
    const entrada = inteiroOuNulo(u.prompt_tokens);
    const saida = inteiroOuNulo(u.completion_tokens);
    const total = inteiroOuNulo(u.total_tokens);
    if (entrada !== null || saida !== null || total !== null) {
      return { entrada, saida, total, origem: "provedor" };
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

      const chave = ambiente[config.nomeDaVariavelDaChave];
      if (typeof chave !== "string" || chave === "" || !CHAVE_SEGURA.test(chave))
        return falha("autenticacao");

      const base = resolverBaseUrl(config.baseUrl, config.nomeDaVariavelDaChave, chave, ambiente);
      if (base === null) return falha("pedido_invalido");

      // Endpoint completo, normalizado como o `fetch` o veria; a chave não pode estar nele e é ESTA URL que vai à rede.
      let destino: string;
      try {
        destino = new URL(`${base}/chat/completions`).href;
      } catch {
        return falha("pedido_invalido");
      }
      if (destino.includes(chave) || config.modelo.includes(chave)) return falha("pedido_invalido");

      const corpo: Record<string, unknown> = {
        model: config.modelo,
        messages: pedido.mensagens.map((m) => ({ role: m.papel, content: m.conteudo })),
        max_tokens: pedido.maxTokens,
        temperature: pedido.temperatura,
        ...(pedido.semente === undefined ? {} : { seed: pedido.semente }),
        stream: false,
      };

      const limite = AbortSignal.timeout(config.timeoutMs);
      const sinal = AbortSignal.any([pedido.sinal, limite]);

      let resp: Response;
      let texto: string;
      try {
        resp = await (deps.fetch ?? fetch)(destino, {
          method: "POST",
          headers: {
            authorization: `Bearer ${chave}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(corpo),
          signal: sinal,
          redirect: "error",
        });
        if (!resp.ok) {
          // O corpo de erro do provedor não é lido nem guardado: pode ecoar o pedido ou a chave.
          await resp.body?.cancel().catch(() => undefined);
          const classe = classeDoStatus(resp.status);
          const espera =
            classe === "limite_de_taxa" ? retryAposMs(resp.headers.get("retry-after")) : undefined;
          return falha(classe, {
            http: resp.status,
            ...(espera === undefined ? {} : { retryAposMs: espera }),
          });
        }
        texto = await resp.text();
      } catch (erro) {
        if (limite.aborted) return falha("timeout");
        // Cancelamento do chamador: o motivo é dele e pode carregar dado pessoal; nada vai ao log.
        if (pedido.sinal.aborted) return falha("indisponivel");
        registrarFalhaDeRede(erro);
        return falha("indisponivel");
      }

      let json: unknown;
      try {
        json = JSON.parse(texto);
      } catch {
        return falha("resposta_invalida", { http: resp.status });
      }
      const escolha = (json as { choices?: unknown } | null)?.choices;
      const primeira = Array.isArray(escolha)
        ? (escolha[0] as Record<string, unknown> | null | undefined)
        : undefined;
      const conteudo = (primeira?.message as { content?: unknown } | null | undefined)?.content;
      if (typeof conteudo !== "string") return falha("resposta_invalida", { http: resp.status });
      const valor: RespostaGerada = {
        texto: conteudo,
        fim: fimDe(primeira?.finish_reason),
        uso: usoDe((json as { usage?: unknown }).usage, pedido, conteudo),
        modelo: config.modelo,
      };
      // Texto do modelo é dado não confiável: se QUALQUER parte do retorno serializado contém a chave (eco no conteúdo,
      // ou número de `usage` igual a ela), a resposta é descartada sem registrar o conteúdo.
      if (JSON.stringify(valor).includes(chave))
        return falha("resposta_invalida", { http: resp.status });
      return { ok: true, valor };
    },
  };
}
