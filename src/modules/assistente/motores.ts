// Leitor de `ASSISTENTE_MOTORES` (T3.1, ASST-11, D-24, D-37). A variável é uma lista JSON de motores; ausente, vazia ou
// `desligado` é a lista vazia: o Assistente fica desligado por padrão e nenhuma variável nova entra na Vercel nesta
// fase (D-01). A leitura é preguiçosa: a função recebe o ambiente; este módulo não toca `process.env` nem `src/lib/env.ts`.
// O erro lista só os caminhos que reprovaram, nunca o valor lido (o texto pode ter sido colado com engano).

import { z } from "zod";
import {
  baseUrlPermitida,
  CAMPOS_DE_MAX_TOKENS,
  type ConfiguracaoDoAdaptador,
  marcadoresSeguros,
} from "./adaptador-openai";
import { ID_DE_PROVEDOR } from "./id-de-provedor";
import { DIMENSAO_DO_BGE_M3 } from "./porta-embeddings";

export const NOME_DA_VARIAVEL_DE_MOTORES = "ASSISTENTE_MOTORES";
export const MAXIMO_DE_MOTORES = 2;

// Modelo: ASCII visível sem espaço, 1 a 200 (o mesmo formato do atestado e do banco); vale para o de chat e o de embeddings.
const FORMATO_DO_MODELO = /^[\x21-\x7e]{1,200}$/;

// `https://` sempre; o loopback http é só de teste e só entra quando QUEM COMPÕE passa `aceitarLoopbackHttp` (plano 04-12a: o
// `montarPortasDoApp` o liga apenas com `JNF_E2E=1` e sem `VERCEL_ENV`). Sem a opção nada muda em produção.
/**
 * A configuração de embeddings do MESMO motor (plano 04-26a): só o modelo e a dimensão. O endereço, a chave (por nome) e o prazo são os do
 * motor; o esquema é estrito, então nada mais cabe aqui. A dimensão é a do `bge-m3` e a do banco (`halfvec(1024)`, migração 0047):
 * qualquer outra é erro de configuração, nunca vetor truncado ou preenchido.
 */
export type ConfiguracaoDeEmbeddingsDoMotor = {
  modelo: string;
  dimensao: typeof DIMENSAO_DO_BGE_M3;
};

/** O motor como `lerMotores` o devolve: o que o adaptador de chat usa mais o campo opcional `embeddings`. */
export type ConfiguracaoDoMotor = ConfiguracaoDoAdaptador & {
  embeddings?: ConfiguracaoDeEmbeddingsDoMotor;
};

export type OpcoesDeLeitura = { aceitarLoopbackHttp?: boolean };

function montarEsquemaDaLista(aceitarLoopbackHttp: boolean) {
  const esquemaDoMotor = z
    .strictObject({
      // O MESMO identificador do livro, do disjuntor e do roteador (e da restrição do banco), com o teto de 32 caracteres da configuração.
      id: z.string().regex(ID_DE_PROVEDOR).max(32),
      // O marcador `{NOME}` só vale no caminho. `baseUrlPermitida` já limita o http a loopback; sem a opção, só https passa.
      baseUrl: z
        .string()
        .max(300)
        .refine((u) => (aceitarLoopbackHttp || u.startsWith("https://")) && baseUrlPermitida(u)),
      modelo: z.string().regex(FORMATO_DO_MODELO),
      nomeDaVariavelDaChave: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
      timeoutMs: z.number().int().min(1_000).max(60_000),
      // Lista FECHADA (plano 04-14, T-04-33): só estes dois booleanos viram campo do corpo do pedido; chave desconhecida ou valor que
      // não é booleano reprova a leitura. Nenhum campo arbitrário chega ao provedor por configuração.
      parametrosExtras: z
        .strictObject({
          enableThinking: z.boolean().optional(),
          rejectIfBusy: z.boolean().optional(),
        })
        .optional(),
      // Nome do campo do teto de tokens: união fechada, nunca texto livre.
      campoDeMaxTokens: z.enum(CAMPOS_DE_MAX_TOKENS).optional(),
      // Embeddings do mesmo motor (plano 04-26a): sem o campo o motor não tem embeddings. Esquema estrito, modelo no formato do de chat.
      embeddings: z
        .strictObject({
          modelo: z.string().regex(FORMATO_DO_MODELO),
          dimensao: z.literal(DIMENSAO_DO_BGE_M3),
        })
        .optional(),
    })
    // Marcador do caminho só nomeia identificador (`..._ID`), nunca a chave nem nome de segredo.
    .refine((m) => marcadoresSeguros(m.baseUrl, m.nomeDaVariavelDaChave), { path: ["baseUrl"] });

  return z
    .array(esquemaDoMotor)
    .max(MAXIMO_DE_MOTORES)
    .refine((lista) => new Set(lista.map((m) => m.id)).size === lista.length, {
      message: "id repetido",
    });
}

const ESQUEMA_DE_PRODUCAO = montarEsquemaDaLista(false);
const ESQUEMA_COM_LOOPBACK_DE_TESTE = montarEsquemaDaLista(true);

export function lerMotores(
  ambiente: Record<string, string | undefined>,
  opcoes: OpcoesDeLeitura = {},
): ConfiguracaoDoMotor[] {
  const bruto = ambiente[NOME_DA_VARIAVEL_DE_MOTORES]?.trim() ?? "";
  if (bruto === "" || bruto.toLowerCase() === "desligado") return [];

  let json: unknown;
  try {
    json = JSON.parse(bruto);
  } catch {
    throw new Error(`${NOME_DA_VARIAVEL_DE_MOTORES} inválida: não é JSON`);
  }
  const esquema =
    opcoes.aceitarLoopbackHttp === true ? ESQUEMA_COM_LOOPBACK_DE_TESTE : ESQUEMA_DE_PRODUCAO;
  const lido = esquema.safeParse(json);
  if (!lido.success) {
    const onde = [
      ...new Set(lido.error.issues.map((i) => (i.path.length ? i.path.join(".") : "lista"))),
    ];
    throw new Error(`${NOME_DA_VARIAVEL_DE_MOTORES} inválida: ${onde.join(", ")}`);
  }
  return lido.data;
}
