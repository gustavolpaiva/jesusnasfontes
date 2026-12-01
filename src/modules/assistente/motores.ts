// Leitor de `ASSISTENTE_MOTORES` (T3.1, ASST-11, D-24, D-37). A variável é uma lista JSON de motores; ausente, vazia ou
// `desligado` é a lista vazia: o Assistente fica desligado por padrão e nenhuma variável nova entra na Vercel nesta
// fase (D-01). A leitura é preguiçosa: a função recebe o ambiente; este módulo não toca `process.env` nem `src/lib/env.ts`.
// O erro lista só os caminhos que reprovaram, nunca o valor lido (o texto pode ter sido colado com engano).

import { z } from "zod";
import {
  baseUrlPermitida,
  type ConfiguracaoDoAdaptador,
  marcadoresSeguros,
} from "./adaptador-openai";
import { ID_DE_PROVEDOR } from "./id-de-provedor";

export const NOME_DA_VARIAVEL_DE_MOTORES = "ASSISTENTE_MOTORES";
export const MAXIMO_DE_MOTORES = 2;

const esquemaDoMotor = z
  .strictObject({
    // O MESMO identificador do livro, do disjuntor e do roteador (e da restrição do banco), com o teto de 32 caracteres da configuração.
    id: z.string().regex(ID_DE_PROVEDOR).max(32),
    // https obrigatório; o marcador `{NOME}` só vale no caminho (o loopback http é só de teste e não passa por aqui).
    baseUrl: z
      .string()
      .max(300)
      .refine((u) => u.startsWith("https://") && baseUrlPermitida(u)),
    modelo: z.string().regex(/^[\x21-\x7e]{1,200}$/),
    nomeDaVariavelDaChave: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
    timeoutMs: z.number().int().min(1_000).max(60_000),
  })
  // Marcador do caminho só nomeia identificador (`..._ID`), nunca a chave nem nome de segredo.
  .refine((m) => marcadoresSeguros(m.baseUrl, m.nomeDaVariavelDaChave), { path: ["baseUrl"] });

const esquemaDaLista = z
  .array(esquemaDoMotor)
  .max(MAXIMO_DE_MOTORES)
  .refine((lista) => new Set(lista.map((m) => m.id)).size === lista.length, {
    message: "id repetido",
  });

export function lerMotores(
  ambiente: Record<string, string | undefined>,
): ConfiguracaoDoAdaptador[] {
  const bruto = ambiente[NOME_DA_VARIAVEL_DE_MOTORES]?.trim() ?? "";
  if (bruto === "" || bruto.toLowerCase() === "desligado") return [];

  let json: unknown;
  try {
    json = JSON.parse(bruto);
  } catch {
    throw new Error(`${NOME_DA_VARIAVEL_DE_MOTORES} inválida: não é JSON`);
  }
  const lido = esquemaDaLista.safeParse(json);
  if (!lido.success) {
    const onde = [
      ...new Set(lido.error.issues.map((i) => (i.path.length ? i.path.join(".") : "lista"))),
    ];
    throw new Error(`${NOME_DA_VARIAVEL_DE_MOTORES} inválida: ${onde.join(", ")}`);
  }
  return lido.data;
}
