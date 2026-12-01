// Vocabulário fechado de Temas (MAPA-05, D-14, plano 03-19): os modelos (planos 21 a 23) e o
// Admin (plano 47) só escolhem entre estes Temas. O esquema é reutilizado pelo lote e pela carga
// (plano 29). Só interpreta texto em memória; nunca abre conexão nem rede. O erro nomeia o campo e
// a regra, nunca carrega o arquivo inteiro.

import { parse as lerYaml } from "yaml";
import { z } from "zod";
import { ErroContrato } from "../../src/modules/acervo/schemas";
import { dataNoTexto } from "./nomes-esquema";

export const ID_TEMA = /^[a-z0-9_-]+$/;
export const TAMANHO_MAX_ID = 40;
export const TAMANHO_MAX_NOME = 60;
export const TAMANHO_MAX_DESCRICAO = 160;
export const MIN_TEMAS = 60;
export const MAX_TEMAS = 100;

// Termos que a interface evita para Tema (03-UI-SPEC, termos a evitar).
const TERMOS_EVITADOS = ["topico", "assunto", "tag"];
// Algarismo de ano (3 a 4 dígitos) não é nome de Tema.
const ANO = /\d{3,4}/;

/** Comparação sem acento e sem caixa: "Perdão" e "perdao" são o mesmo nome. */
export function semAcentoECaixa(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export const esquemaTema = z.strictObject({
  id: z
    .string()
    .regex(ID_TEMA, "id deve usar só letras minúsculas, números, hífen ou sublinhado")
    .max(TAMANHO_MAX_ID, `id deve ter até ${TAMANHO_MAX_ID} caracteres`),
  nome_pt: z
    .string()
    .min(2, "nome_pt deve ter ao menos 2 caracteres")
    .max(TAMANHO_MAX_NOME, `nome_pt deve ter até ${TAMANHO_MAX_NOME} caracteres`)
    .refine(
      (nome) => !TERMOS_EVITADOS.some((termo) => semAcentoECaixa(nome).includes(termo)),
      "nome_pt não pode conter tópico, assunto ou tag",
    )
    .refine((nome) => !ANO.test(nome), "nome_pt não pode conter algarismo de ano")
    .refine(
      (nome) => dataNoTexto(nome) === null,
      "nome_pt não pode conter data, era ou ano por extenso (MAPA-11)",
    ),
  descricao_pt: z
    .string()
    .min(1, "descricao_pt não pode ser vazia")
    .max(TAMANHO_MAX_DESCRICAO, `descricao_pt deve ter até ${TAMANHO_MAX_DESCRICAO} caracteres`)
    .refine((texto) => !texto.includes("!"), "descricao_pt não pode conter ponto de exclamação")
    .refine(
      (texto) => dataNoTexto(texto) === null,
      "descricao_pt não pode conter data, era ou ano por extenso (MAPA-11)",
    ),
  grupo: z.string().min(1, "grupo não pode ser vazio").max(TAMANHO_MAX_NOME),
});

export const esquemaVocabulario = z
  .strictObject({
    temas: z
      .array(esquemaTema)
      .min(MIN_TEMAS, `o vocabulário precisa de ao menos ${MIN_TEMAS} Temas`)
      .max(MAX_TEMAS, `o vocabulário aceita no máximo ${MAX_TEMAS} Temas`),
  })
  .superRefine((dado, ctx) => {
    const ids = new Set<string>();
    const nomes = new Set<string>();
    for (const [i, tema] of dado.temas.entries()) {
      if (ids.has(tema.id))
        ctx.addIssue({ code: "custom", path: ["temas", i, "id"], message: "id repetido" });
      ids.add(tema.id);
      const nome = semAcentoECaixa(tema.nome_pt);
      if (nomes.has(nome))
        ctx.addIssue({
          code: "custom",
          path: ["temas", i, "nome_pt"],
          message: "nome_pt repetido (sem acento e sem caixa)",
        });
      nomes.add(nome);
    }
  });

export type Tema = z.infer<typeof esquemaTema>;
export type Vocabulario = z.infer<typeof esquemaVocabulario>;

/** Interpreta o YAML do vocabulário; falha com ErroContrato nomeando campo e regra. */
export function interpretarVocabularioYaml(
  texto: string,
  arquivo = "temas-vocabulario.yaml",
): Vocabulario {
  let dado: unknown;
  try {
    dado = lerYaml(texto);
  } catch {
    throw new ErroContrato(`${arquivo}: YAML ilegível`);
  }
  if (dado == null) throw new ErroContrato(`${arquivo}: arquivo vazio`);
  const resultado = esquemaVocabulario.safeParse(dado);
  if (!resultado.success) {
    const mensagens = resultado.error.issues.map(
      (issue) => `${issue.path.join(".") || "raiz"}: ${issue.message}`,
    );
    throw new ErroContrato(`${arquivo}: ${mensagens.join("; ")}`);
  }
  return resultado.data;
}
