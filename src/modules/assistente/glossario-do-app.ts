import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { registrarErro } from "@/lib/registro";

// Glossário estático pt para en que o app usa na expansão da consulta (plano 04-12b, ASST-01, D-29). Lê `data/mapa-ia/glossario-pt-en.yaml`
// UMA vez por processo (caminho a partir de `process.cwd()`, como o resto do produto lê dados em tempo de execução; o plano 04-13a garante
// que o arquivo entra no rastreamento do build) e o devolve como mapa `pt -> termos em inglês`, que `expandirConsulta` consome.
//
// Falha de leitura, YAML quebrado ou forma inesperada devolvem glossário VAZIO (a expansão segue, sem termos ingleses, e a consulta em
// português ainda recupera) e registram só contexto e classe (`registrarErro`): nada do conteúdo lido, nem do erro, vai ao registro. A
// falha também fica na memória do processo: sem isso, cada pergunta releria um arquivo quebrado e repetiria a linha de registro.
// A conferência estrita do conteúdo (tamanho, ASCII, termos nos derivados) é do script do glossário (`scripts/assistente`); aqui só a
// forma de que a expansão precisa.

export type GlossarioDoApp = ReadonlyMap<string, readonly string[]>;

const esquemaDoArquivo = z.object({
  entradas: z.array(
    z.object({
      pt: z.string().min(1),
      en: z.array(z.string().min(1)).min(1),
    }),
  ),
});

export type OpcoesDoGlossario = {
  /** Caminho do YAML; o padrão é o do produto. */
  caminho?: string;
  /** Leitor de arquivo (só os testes o trocam). */
  ler?: (caminho: string) => string;
};

/** Fábrica: devolve uma função que lê no primeiro uso e guarda o resultado (inclusive o vazio de uma falha) pelo resto do processo. */
export function fabricarGlossarioDoApp(opcoes: OpcoesDoGlossario = {}): () => GlossarioDoApp {
  let guardado: GlossarioDoApp | null = null;
  return function obterGlossario(): GlossarioDoApp {
    if (guardado !== null) return guardado;
    try {
      const caminho =
        opcoes.caminho ?? join(process.cwd(), "data", "mapa-ia", "glossario-pt-en.yaml");
      const ler = opcoes.ler ?? ((c: string) => readFileSync(c, "utf8"));
      const arquivo = esquemaDoArquivo.parse(parse(ler(caminho)));
      guardado = new Map(arquivo.entradas.map((e) => [e.pt, [...e.en]] as const));
    } catch (erro) {
      registrarErro("assistente-glossario", erro);
      guardado = new Map();
    }
    return guardado;
  };
}

/** O glossário do produto, lido uma vez por processo. */
export const glossarioDoApp: () => GlossarioDoApp = fabricarGlossarioDoApp();
