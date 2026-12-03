// Adaptador de embeddings OpenAI-compatível (`POST {baseUrl}/embeddings`) da Cloudflare Workers AI (plano 04-14, ASST-01, D-37).
// Só `fetch` nativo, pelo MESMO envio do chat: chave por nome, URL com marcador só `_ID`, prazo por `AbortSignal`, redirecionamento
// recusado e mapeamento de erro (inclusive 3036, 3040 e 5035) são REAPROVEITADOS de `adaptador-openai.ts`, não copiados.
//
// Regras de segurança (`credential-isolation`, `provedor-sem-sandbox`, T-04-31, T-04-34):
// - a chave é lida do ambiente POR NOME, só dentro de `embutir`, e nunca entra em retorno, log, erro nem URL;
// - o erro devolvido carrega só classe e números; do corpo de erro lê-se um inteiro de campo fixo (ver o adaptador do chat);
// - UMA chamada HTTP por `embutir`, sem retry interno;
// - o pedido leva `model` e `input` e nada além: `truncate_inputs` NÃO é enviado (o padrão da API falha alto em vez de truncar em
//   silêncio; um texto longo demais vira erro do provedor, nunca vetor de um texto cortado);
// - a resposta é conferida antes de virar vetor: tamanho do lote, `index` único e dentro do intervalo, dimensão exata, números
//   finitos e vetor não nulo; a normalização é nossa. Qualquer falha é `resposta_invalida` (falha alta na primeira chamada);
// - o formato `data[].embedding` é [ASSUMED] igual ao da OpenAI (suposições A1 e A2 da pesquisa); o SP-10/SP-13 o confirma.

import {
  type DependenciasDoAdaptador,
  inteiroOuNulo,
  postarJson,
  prepararDestino,
} from "./adaptador-openai";
import type { ClasseDeErro, ErroDaPorta, Resultado, UsoRelatado } from "./porta";
import {
  dimensaoValida,
  entradaEstimada,
  loteBemFormado,
  normalizarVetor,
  type PortaDeEmbeddings,
  type ResultadoDeEmbeddings,
} from "./porta-embeddings";

export type ConfiguracaoDeEmbeddings = {
  id: string;
  // `https://host/caminho`; marcadores `{NOME_ID}` só no caminho (mesma regra do chat).
  baseUrl: string;
  // Sem valor padrão: o modelo e a dimensão saem da configuração e da medição da Fase 4 (D-37).
  modelo: string;
  nomeDaVariavelDaChave: string;
  timeoutMs: number;
  // Dimensão exata esperada do vetor (bge-m3: 1.024).
  dimensao: number;
};

export type DependenciasDeEmbeddings = DependenciasDoAdaptador;

function falha(classe: ClasseDeErro, extra: Omit<ErroDaPorta, "classe"> = {}): Resultado<never> {
  return { ok: false, erro: { classe, ...extra } };
}

// `usage` do provedor quando vem legível; senão estimativa por caracteres/4, marcada. Embeddings não têm tokens de saída.
function usoDe(usage: unknown, textos: readonly string[]): UsoRelatado {
  if (usage !== null && typeof usage === "object") {
    const u = usage as Record<string, unknown>;
    const entrada = inteiroOuNulo(u.prompt_tokens);
    const saida = inteiroOuNulo(u.completion_tokens);
    const total = inteiroOuNulo(u.total_tokens);
    if (entrada !== null || saida !== null || total !== null) {
      return { entrada, saida, total, origem: "provedor" };
    }
  }
  const entrada = entradaEstimada(textos);
  return { entrada, saida: null, total: entrada, origem: "estimado" };
}

export function criarAdaptadorDeEmbeddings(
  config: ConfiguracaoDeEmbeddings,
  deps: DependenciasDeEmbeddings = {},
): PortaDeEmbeddings {
  return {
    id: config.id,
    modelo: config.modelo,
    dimensao: config.dimensao,
    async embutir(textos, sinal): Promise<Resultado<ResultadoDeEmbeddings>> {
      // Leitura preguiçosa: o ambiente só é consultado aqui, a cada chamada.
      const ambiente = deps.ambiente ?? process.env;

      if (!loteBemFormado(textos) || !dimensaoValida(config.dimensao)) {
        return falha("pedido_invalido");
      }

      const alvo = prepararDestino(config, "/embeddings", ambiente);
      if (!alvo.ok) return alvo;
      const { chave, destino } = alvo.valor;

      const enviado = await postarJson({
        destino,
        chave,
        corpo: { model: config.modelo, input: textos },
        timeoutMs: config.timeoutMs,
        sinal,
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
        ...(deps.agora ? { agora: deps.agora } : {}),
      });
      if (!enviado.ok) return enviado;
      const { texto, http } = enviado.valor;
      const invalida = () => falha("resposta_invalida", { http });

      let json: unknown;
      try {
        json = JSON.parse(texto);
      } catch {
        return invalida();
      }
      const dados = (json as { data?: unknown } | null)?.data;
      if (!Array.isArray(dados) || dados.length !== textos.length) return invalida();

      // `index` único e dentro do intervalo; o vetor volta NA ORDEM do pedido, não na ordem de `data`.
      const vetores: (number[] | undefined)[] = new Array<number[] | undefined>(textos.length);
      for (const item of dados) {
        const indice = (item as { index?: unknown } | null)?.index;
        const embedding = (item as { embedding?: unknown } | null)?.embedding;
        if (typeof indice !== "number" || !Number.isInteger(indice)) return invalida();
        if (indice < 0 || indice >= textos.length || vetores[indice] !== undefined)
          return invalida();
        if (!Array.isArray(embedding) || embedding.length !== config.dimensao) return invalida();
        const normalizado = normalizarVetor(embedding as number[]);
        if (normalizado === null) return invalida();
        vetores[indice] = normalizado;
      }
      // Com o tamanho igual ao do pedido, índices únicos e dentro do intervalo, todos os lugares estão preenchidos.
      if (vetores.some((v) => v === undefined)) return invalida();

      const valor: ResultadoDeEmbeddings = {
        vetores: vetores as number[][],
        uso: usoDe((json as { usage?: unknown }).usage, textos),
        modelo: config.modelo,
      };
      // Dado não confiável: número de `usage` igual à chave descarta a resposta (os vetores só passam como números finitos).
      if (JSON.stringify({ uso: valor.uso, modelo: valor.modelo }).includes(chave))
        return invalida();
      return { ok: true, valor };
    },
  };
}
