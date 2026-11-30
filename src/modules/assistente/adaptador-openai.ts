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
const CHAVE_SEGURA = /^[\x21-\x7e]+$/; // ASCII visível, sem espaço nem controle: nunca forja cabeçalho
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
  if (/[{}]/.test(caminho.replace(MARCADOR, ""))) return false;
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

function resolverBaseUrl(
  baseUrl: string,
  ambiente: Record<string, string | undefined>,
): string | null {
  if (!baseUrlPermitida(baseUrl)) return null;
  let faltou = false;
  const resolvida = baseUrl.replace(MARCADOR, (_inteiro, nome: string) => {
    const valor = ambiente[nome];
    if (typeof valor !== "string" || !VALOR_DE_MARCADOR.test(valor)) {
      faltou = true;
      return "";
    }
    return valor;
  });
  return faltou ? null : resolvida.replace(/\/+$/, "");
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

function classeDoStatus(status: number): ClasseDeErro {
  if (status === 401 || status === 403) return "autenticacao";
  if (status === 429) return "limite_de_taxa";
  if (status === 404 || status === 410) return "modelo_aposentado";
  if (status === 408) return "timeout";
  if (status >= 500) return "indisponivel";
  // 400, 422 e qualquer outro 4xx/3xx/1xx: o pedido ou a configuração é nossa, não tenta o próximo motor às cegas.
  return "pedido_invalido";
}

function retryAposMs(cabecalho: string | null): number | undefined {
  if (cabecalho === null || !/^\d{1,7}$/.test(cabecalho.trim())) return undefined;
  return Math.min(Number(cabecalho.trim()), RETRY_APOS_MAXIMO_S) * 1000;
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

      const base = resolverBaseUrl(config.baseUrl, ambiente);
      if (base === null) return falha("pedido_invalido");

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
        resp = await (deps.fetch ?? fetch)(`${base}/chat/completions`, {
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
        // Só rótulo fixo, código e nome da classe: nunca a mensagem do erro (pode carregar URL, cabeçalho ou chave).
        registrarErro("assistente.adaptador.rede", erro);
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

      return {
        ok: true,
        valor: {
          texto: conteudo,
          fim: fimDe(primeira?.finish_reason),
          uso: usoDe((json as { usage?: unknown }).usage, pedido, conteudo),
          modelo: config.modelo,
        },
      };
    },
  };
}
