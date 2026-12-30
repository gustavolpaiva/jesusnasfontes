import { createHash } from "node:crypto";
import { z } from "zod";
import { GRAUS, normalizarEspaco } from "@/modules/acervo/schemas";

// Contrato dos arquivos de Temas: a estrutura editorial (`temas.yaml`) e as notas propostas por IA. Mensagem de erro
// nomeia o campo e a regra, nunca o texto da nota. A conferência de máquina contra o mundo (ficha, parágrafo,
// versículo) é do validador; aqui só a FORMA e as regras que dependem de um único arquivo.

/** Teto de notas somando todos os arquivos de notas. Mudar é mudar esta constante, por decisão do dono. */
export const TETO_DE_NOTAS = 20;

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const DATA = /^\d{4}-\d{2}-\d{2}$/;
const PADRAO_ID_DE_ITEM = /^(argumento|trecho)-[1-9][0-9]*$/;
const TRANSLITERACAO = /^[a-z]+(-[a-z]+)*$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const slug = z.string().regex(SLUG, "deve ser kebab-case (letras minúsculas, números e hífens)");

// Texto da nota entra na tela como texto React: aqui se recusa o que pediria interpretação (HTML, Markdown, endereço),
// para o autor não esperar um efeito que a tela não dá.
const SINAL_DE_MARCACAO = /[<>`]|\*\*|\]\(|https?:|www\./iu;
const textoPuro = (min: number, max: number) =>
  z
    .string()
    .refine((t) => normalizarEspaco(t).length >= min, `no mínimo ${min} caractere(s)`)
    .refine((t) => t.length <= max, `no máximo ${max} caracteres`)
    .refine((t) => !SINAL_DE_MARCACAO.test(t), "texto puro: sem HTML, Markdown nem endereço");

const dataReal = z
  .string()
  .regex(DATA, "use AAAA-MM-DD")
  .refine((d) => {
    const v = new Date(`${d}T00:00:00Z`);
    return !Number.isNaN(v.getTime()) && v.toISOString().startsWith(d);
  }, "data inexistente");

const fornecedor = slug;
// Nome canônico do modelo: sem janela de contexto entre parênteses (`ai-coauthorship`).
const modelo = z
  .string()
  .min(1)
  .max(60)
  .refine((m) => !/[()]/u.test(m), "nome canônico, sem janela de contexto nem parênteses");

const esquemaProposta = z.object({ fornecedor, modelo }).strict();

export const VEREDITOS = ["sustenta", "nao-sustenta"] as const;

const esquemaConferencia = z
  .object({
    fornecedor,
    modelo,
    data: dataReal,
    veredito: z.enum(VEREDITOS),
    hash: z.string().regex(/^[0-9a-f]{64}$/, "sha256 em hexadecimal minúsculo"),
  })
  .strict();

const IDIOMAS_DO_TRECHO = ["pt", "en", "grc"] as const;
const idioma = z.enum(IDIOMAS_DO_TRECHO);

const esquemaCitacaoDeFicha = z
  .object({
    alvo: z.literal("ficha"),
    ficha: slug,
    item: z.string().regex(PADRAO_ID_DE_ITEM, "item inválido (use argumento-N ou trecho-N)"),
    trecho: z.string().min(1).max(300, "no máximo 300 caracteres").nullish().default(null),
    idioma: idioma.nullish().default(null),
  })
  .strict();

const esquemaCitacaoDeParagrafo = z
  .object({
    alvo: z.literal("paragrafo"),
    fonte: slug,
    ref: z.string().regex(REF, "referência inválida"),
    trecho: z
      .string()
      .refine((t) => normalizarEspaco(t).length >= 12, "no mínimo 12 caracteres")
      .refine((t) => normalizarEspaco(t).length <= 600, "no máximo 600 caracteres"),
    idioma,
  })
  .strict();

const esquemaCitacaoDePassagem = z
  .object({
    alvo: z.literal("passagem"),
    referencia: z.string().trim().min(3).max(60),
    edicao: z.enum(["n4", "tr"]),
  })
  .strict();

const esquemaCitacao = z
  .discriminatedUnion("alvo", [
    esquemaCitacaoDeFicha,
    esquemaCitacaoDeParagrafo,
    esquemaCitacaoDePassagem,
  ])
  .superRefine((c, ctx) => {
    // O banco exige idioma sempre que há trecho; e idioma sem trecho não diz nada.
    if (c.alvo === "ficha" && (c.trecho === null) !== (c.idioma === null))
      ctx.addIssue({
        code: "custom",
        path: [c.trecho === null ? "idioma" : "trecho"],
        message: "trecho e idioma andam juntos",
      });
  });

const esquemaTestemunho = z
  .object({
    sigla: z.string().regex(/^[A-Za-z0-9]{1,6}$/, "sigla de 1 a 6 caracteres"),
    nome: textoPuro(1, 60),
    leitura: z.enum(["traz", "omite", "outra"]),
    detalhe: textoPuro(1, 200).nullish().default(null),
    datacao: textoPuro(1, 60).nullish().default(null),
  })
  .strict();

const esquemaEco = z
  .object({
    lingua: z.enum(["he", "arc"]),
    transliteracao: z.string().regex(TRANSLITERACAO, "transliteração em minúsculas, sem acento"),
    glosa: textoPuro(1, 120),
  })
  .strict();

export const esquemaNota = z
  .object({
    id: slug,
    tipo: z.enum(["palavra", "variante"]),
    versiculo: z.string().trim().min(3).max(60),
    titulo: textoPuro(1, 120),
    resumo: textoPuro(1, 240),
    texto: textoPuro(1, 1200),
    termo: z
      .string()
      .min(1)
      .max(60)
      .refine((t) => t === t.normalize("NFC"), "o lema deve estar em NFC")
      .nullish()
      .default(null),
    eco: esquemaEco.nullish().default(null),
    testemunhos: z.array(esquemaTestemunho).max(12).default([]),
    grau: z.enum(GRAUS),
    citacoes: z.array(esquemaCitacao).min(1, "a nota precisa de ao menos uma Citação").max(8),
    // Ausente = pendente: a carga não leva a nota para o banco.
    conferencia: esquemaConferencia.nullish().default(null),
  })
  .strict()
  .superRefine((n, ctx) => {
    if (n.tipo === "palavra") {
      if (n.termo === null)
        ctx.addIssue({ code: "custom", path: ["termo"], message: "nota de palavra exige o termo" });
      if (n.testemunhos.length > 0)
        ctx.addIssue({
          code: "custom",
          path: ["testemunhos"],
          message: "testemunhos são da nota de variante",
        });
    } else {
      if (n.termo !== null || n.eco !== null)
        ctx.addIssue({
          code: "custom",
          path: ["termo"],
          message: "termo e eco são da nota de palavra",
        });
      if (n.testemunhos.length === 0)
        ctx.addIssue({
          code: "custom",
          path: ["testemunhos"],
          message: "nota de variante exige ao menos um testemunho",
        });
    }
    if (n.eco !== null && n.termo === null)
      ctx.addIssue({ code: "custom", path: ["eco"], message: "eco exige o termo" });
  });

export type NotaDoArquivo = z.infer<typeof esquemaNota>;

const esquemaTermoDoGlossario = z
  .object({ termo: textoPuro(1, 80), definicao: textoPuro(1, 600) })
  .strict();

export const esquemaNotasDoTema = z
  .object({
    tema: slug,
    // Monótona: a carga nunca leva o Tema para trás.
    revisao: z.number().int().min(1),
    proposta: esquemaProposta,
    glossario: z
      .object({
        conferencia: esquemaConferencia.nullish().default(null),
        termos: z.array(esquemaTermoDoGlossario).min(1).max(40),
      })
      .strict()
      .optional(),
    notas: z.array(esquemaNota).max(TETO_DE_NOTAS, `no máximo ${TETO_DE_NOTAS} notas`),
  })
  .strict()
  .superRefine((arq, ctx) => {
    const ids = new Set<string>();
    for (const [i, n] of arq.notas.entries()) {
      if (ids.has(n.id))
        ctx.addIssue({ code: "custom", path: ["notas", i, "id"], message: `id repetido: ${n.id}` });
      ids.add(n.id);
      // D7-06: o conferente não é do fornecedor de quem propôs.
      if (n.conferencia && n.conferencia.fornecedor === arq.proposta.fornecedor)
        ctx.addIssue({
          code: "custom",
          path: ["notas", i, "conferencia", "fornecedor"],
          message: "o conferente não pode ser do mesmo fornecedor de quem propôs",
        });
    }
    const termos = new Set<string>();
    for (const [i, t] of (arq.glossario?.termos ?? []).entries()) {
      const chave = t.termo.normalize("NFC").toLowerCase();
      if (termos.has(chave))
        ctx.addIssue({
          code: "custom",
          path: ["glossario", "termos", i, "termo"],
          message: "termo repetido",
        });
      termos.add(chave);
    }
    const g = arq.glossario?.conferencia;
    if (g && g.fornecedor === arq.proposta.fornecedor)
      ctx.addIssue({
        code: "custom",
        path: ["glossario", "conferencia", "fornecedor"],
        message: "o conferente não pode ser do mesmo fornecedor de quem propôs",
      });
  });

export type NotasDoTemaArquivo = z.infer<typeof esquemaNotasDoTema>;

export const esquemaTemas = z
  .array(
    z
      .object({
        id: slug,
        nome: z.string().trim().min(1).max(80),
        resumo: z.string().trim().min(1).max(600),
        estudos: z.array(slug).min(1).max(30),
      })
      .strict(),
  )
  .min(1)
  .superRefine((temas, ctx) => {
    const ids = new Set<string>();
    for (const [i, t] of temas.entries()) {
      if (ids.has(t.id))
        ctx.addIssue({ code: "custom", path: [i, "id"], message: `Tema repetido: ${t.id}` });
      ids.add(t.id);
      if (new Set(t.estudos).size !== t.estudos.length)
        ctx.addIssue({ code: "custom", path: [i, "estudos"], message: "Estudo repetido no Tema" });
    }
  });

export type TemasDoArquivo = z.infer<typeof esquemaTemas>;

// ───────────────────────── hash ─────────────────────────

/** JSON canônico: chaves ordenadas, texto com espaço normalizado, ausente igual a nulo. */
function canonico(valor: unknown): string {
  if (valor === undefined || valor === null) return "null";
  if (typeof valor === "string") return JSON.stringify(normalizarEspaco(valor));
  if (Array.isArray(valor)) return `[${valor.map(canonico).join(",")}]`;
  if (typeof valor === "object") {
    const o = valor as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonico(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(valor);
}

/**
 * sha256 do conteúdo que o conferente leu. A `conferencia` fica de fora de propósito: ela carrega este hash. Mudou
 * qualquer campo abaixo depois da conferência, o hash muda e a carga recusa a nota.
 */
export function hashDaNota(nota: NotaDoArquivo): string {
  const conteudo = {
    id: nota.id,
    tipo: nota.tipo,
    versiculo: nota.versiculo,
    titulo: nota.titulo,
    resumo: nota.resumo,
    texto: nota.texto,
    termo: nota.termo,
    eco: nota.eco,
    testemunhos: nota.testemunhos,
    grau: nota.grau,
    citacoes: nota.citacoes,
  };
  return createHash("sha256")
    .update(`jnf-nota-v1\n${canonico(conteudo)}`, "utf8")
    .digest("hex");
}

/** Carimbo da lista de termos, com a mesma normalização usada nas notas. */
export function hashDoGlossario(termos: readonly { termo: string; definicao: string }[]): string {
  return createHash("sha256")
    .update(`jnf-glossario-v1\n${canonico(termos)}`, "utf8")
    .digest("hex");
}
