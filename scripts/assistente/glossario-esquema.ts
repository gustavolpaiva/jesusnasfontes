// Esquema do glossário estático pt → en do SP-10 (plano 03-64, D-29, ASST-12): a ponte lexical
// entre a pergunta em português e o texto majoritariamente inglês do Acervo, SEM modelo. O
// glossário é montado a partir das `palavras_chave_pt` das seções e do vocabulário dos derivados,
// nunca do gabarito (para não ajustar a expansão às perguntas). Cada termo `en` só vale se
// aparece em algum parágrafo dos derivados publicados, e cada `pt` só vale se é palavra-chave de
// alguma seção ou nome próprio presente no texto — conferido por máquina em
// `conferirContraDerivados`. A expansão com este glossário é medida na execução de base lexical;
// a comparação com expansão por modelo fica na Fase 4. Só lê arquivos locais pela interface de
// `scripts/acervo/derivados.ts` (lock conferido); nenhum módulo de rede nem de banco.

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as lerYaml } from "yaml";
import { z } from "zod";
import {
  type Derivado,
  ErroContrato,
  interpretarFonteYaml,
} from "../../src/modules/acervo/schemas";
import { lerDerivado, lerLock, PASTA_DERIVADOS, verificarDerivados } from "../acervo/derivados";

export const MIN_ENTRADAS = 150;
export const MAX_ENTRADAS = 300;
export const MAX_TERMOS_EN = 4;

// Termo em inglês: ASCII imprimível, de uma ou duas palavras ("Pilate", "Pontius Pilate").
const ASCII_IMPRIMIVEL = /^[\x20-\x7E]+$/;

/** Comparação sem acento e sem caixa: "Tácito" e "tacito" são a mesma palavra. */
export function semAcentoECaixa(texto: string): string {
  return texto.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const esquemaEntrada = z
  .strictObject({
    pt: z.string().min(1, "pt não pode ser vazio"),
    en: z
      .array(
        z
          .string()
          .min(1, "termo en não pode ser vazio")
          .regex(ASCII_IMPRIMIVEL, "termo en deve ser ASCII")
          .refine(
            (t) => t.trim().split(/\s+/).length <= 2,
            "termo en deve ter uma ou duas palavras",
          ),
      )
      .min(1, "cada entrada precisa de ao menos 1 termo en")
      .max(MAX_TERMOS_EN, `cada entrada aceita no máximo ${MAX_TERMOS_EN} termos en`),
  })
  .superRefine((entrada, ctx) => {
    const vistos = new Set<string>();
    for (const termo of entrada.en) {
      const chave = termo.toLowerCase();
      if (vistos.has(chave))
        ctx.addIssue({ code: "custom", path: ["en"], message: "termo en repetido" });
      vistos.add(chave);
    }
  });

export const esquemaGlossario = z
  .strictObject({
    entradas: z
      .array(esquemaEntrada)
      .min(MIN_ENTRADAS, `o glossário precisa de ao menos ${MIN_ENTRADAS} entradas`)
      .max(MAX_ENTRADAS, `o glossário aceita no máximo ${MAX_ENTRADAS} entradas`),
  })
  .superRefine((dado, ctx) => {
    const vistos = new Set<string>();
    for (const [i, entrada] of dado.entradas.entries()) {
      const chave = semAcentoECaixa(entrada.pt);
      if (vistos.has(chave))
        ctx.addIssue({
          code: "custom",
          path: ["entradas", i, "pt"],
          message: "pt repetido (sem acento e sem caixa)",
        });
      vistos.add(chave);
    }
  });

export type EntradaGlossario = z.infer<typeof esquemaEntrada>;
export type Glossario = z.infer<typeof esquemaGlossario>;

/** Interpreta o YAML do glossário; falha com ErroContrato nomeando campo e regra. */
export function interpretarGlossarioYaml(
  texto: string,
  arquivo = "glossario-pt-en.yaml",
): Glossario {
  let dado: unknown;
  try {
    dado = lerYaml(texto);
  } catch {
    throw new ErroContrato(`${arquivo}: YAML ilegível`);
  }
  if (dado == null) throw new ErroContrato(`${arquivo}: arquivo vazio`);
  const resultado = esquemaGlossario.safeParse(dado);
  if (!resultado.success) {
    const mensagens = resultado.error.issues.map(
      (issue) => `${issue.path.join(".") || "raiz"}: ${issue.message}`,
    );
    throw new ErroContrato(`${arquivo}: ${mensagens.join("; ")}`);
  }
  return resultado.data;
}

export type CorpusGlossario = {
  derivados: Derivado[];
  palavrasChavePt: string[];
};

export type ReprovadosGlossario = {
  /** Termo em inglês que não aparece, como palavra inteira e sem caixa, em nenhum parágrafo. */
  enSemParagrafo: { pt: string; en: string }[];
  /** `pt` que não é palavra-chave de nenhuma seção nem nome próprio presente no texto. */
  ptSemPalavraChave: string[];
};

const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Presença como palavra inteira, sem caixa e sem acento; termo de duas palavras aceita espaços soltos. */
function apareceNoTexto(textosNormalizados: string[], termo: string): boolean {
  const alvo = semAcentoECaixa(termo).trim().split(/\s+/).map(escapar).join("\\s+");
  const re = new RegExp(`(?<![a-z0-9])${alvo}(?![a-z0-9])`);
  return textosNormalizados.some((texto) => re.test(texto));
}

/**
 * Confere o glossário contra o corpus: reprova `en` ausente de todo parágrafo e `pt` que não é
 * palavra-chave de seção nem aparece no texto. Devolve as listas de reprovados por rótulo;
 * listas vazias significam conferido.
 */
export function conferirContraDerivados(
  glossario: Glossario,
  corpus: CorpusGlossario,
): ReprovadosGlossario {
  const textos = corpus.derivados.flatMap((d) =>
    d.secoes.flatMap((s) => s.paragrafos.map((p) => semAcentoECaixa(p.texto))),
  );
  const palavrasChave = new Set(corpus.palavrasChavePt.map(semAcentoECaixa));
  const reprovados: ReprovadosGlossario = { enSemParagrafo: [], ptSemPalavraChave: [] };
  for (const entrada of glossario.entradas) {
    for (const en of entrada.en) {
      if (!apareceNoTexto(textos, en)) reprovados.enSemParagrafo.push({ pt: entrada.pt, en });
    }
    if (!palavrasChave.has(semAcentoECaixa(entrada.pt)) && !apareceNoTexto(textos, entrada.pt))
      reprovados.ptSemPalavraChave.push(entrada.pt);
  }
  return reprovados;
}

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PASTA_FONTES = path.join(RAIZ, "content", "acervo", "fontes");

/**
 * Monta o corpus real: os derivados das Fontes publicadas, lidos só pela interface de
 * `scripts/acervo/derivados.ts` (sha256 conferido contra o lock), e as `palavras_chave_pt` das
 * seções dessas mesmas Fontes.
 */
export function lerCorpus(pastaFontes: string = PASTA_FONTES): CorpusGlossario {
  const lock = lerLock();
  const conferidos = verificarDerivados(PASTA_DERIVADOS, lock);
  const publicadas = new Set(
    readdirSync(pastaFontes)
      .filter((nome) => nome.endsWith(".yaml"))
      .sort()
      .map((nome) => ({
        slug: nome.slice(0, -".yaml".length),
        fonte: interpretarFonteYaml(readFileSync(path.join(pastaFontes, nome), "utf8"), nome),
      }))
      .filter((f) => f.fonte.publicada)
      .map((f) => f.slug),
  );
  const derivados = conferidos
    .filter((c) => publicadas.has(c.slug))
    .map((c) => lerDerivado(PASTA_DERIVADOS, lock, c.slug));
  const palavrasChavePt = readdirSync(pastaFontes)
    .filter((nome) => nome.endsWith(".yaml"))
    .sort()
    .flatMap((nome) => {
      const fonte = interpretarFonteYaml(readFileSync(path.join(pastaFontes, nome), "utf8"), nome);
      return fonte.publicada ? fonte.secoes.flatMap((s) => s.palavras_chave_pt) : [];
    });
  return { derivados, palavrasChavePt };
}
