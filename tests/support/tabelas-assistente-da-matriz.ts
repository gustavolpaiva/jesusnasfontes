import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { EntradaDaMatriz } from "./matriz-privilegios/tipos";

// As tabelas `acervo.assistente_*` que o catálogo deve ter, derivadas da matriz de privilégios declarativa (um arquivo por plano de migração).
// Tabela nova do Assistente entra na matriz (o harness do Mapa a exige) e, por isso, entra aqui sozinha: nenhum teste duplica a lista à mão.
// Ordenada, para comparar direto com o catálogo (`order by relname`).

const PASTA = path.join(path.dirname(fileURLToPath(import.meta.url)), "matriz-privilegios");

async function entradasDoAssistente(): Promise<EntradaDaMatriz[]> {
  const lidas = new Map<string, EntradaDaMatriz>();
  for (const arquivo of readdirSync(PASTA).filter((n) => n.endsWith(".ts") && n !== "tipos.ts")) {
    const modulo = (await import(`./matriz-privilegios/${arquivo.replace(/\.ts$/, "")}.ts`)) as {
      default?: EntradaDaMatriz[];
    };
    if (!Array.isArray(modulo.default)) {
      throw new Error(`matriz-privilegios/${arquivo} precisa exportar default: EntradaDaMatriz[]`);
    }
    for (const e of modulo.default) if (e.tabela.startsWith("assistente_")) lidas.set(e.tabela, e);
  }
  return [...lidas.values()].sort((a, b) => a.tabela.localeCompare(b.tabela));
}

export async function tabelasDoAssistenteNaMatriz(): Promise<string[]> {
  return (await entradasDoAssistente()).map((e) => e.tabela);
}

/** Tabelas `assistente_*` em que a matriz dá ao papel `nenhum` privilégio (o 42501 é exigido só nelas; as demais a matriz do Mapa confere). */
export async function tabelasSemPrivilegioParaOPapel(papel: "app" | "carga"): Promise<string[]> {
  return (await entradasDoAssistente()).filter((e) => e[papel] === "nenhum").map((e) => e.tabela);
}
