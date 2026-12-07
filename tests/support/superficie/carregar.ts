import { readdirSync } from "node:fs";
import { join } from "node:path";

// Entradas de superfície do Assistente (plano 04-02, ASST-16): quem importa o módulo `src/modules/assistente` de fora dele, ou
// escreve a palavra "Assistente" em `src/app` e `src/components`, aparece AQUI, por arquivo e com a razão escrita. O teste
// `tests/unit/assistente/sem-superficie.test.ts` confere nos dois sentidos: importador sem entrada reprova, entrada sem
// importador (e sem `texto`) reprova.
//
// Cada plano que cria um importador cria o SEU arquivo `04-NN.ts` (ou `04-NNa.ts`) nesta pasta, no mesmo commit, exportando por
// padrão uma lista de `EntradaDeSuperficie`. Nunca se edita o arquivo de outro plano: planos da mesma onda não disputam arquivo.
// As ferramentas da Fase 3 ficam em `fase3.ts`.

export type EntradaDeSuperficie = {
  /** Caminho relativo à raiz do produto, com `/` (por exemplo `src/app/assistente/page.tsx`). */
  arquivo: string;
  /** Por que este arquivo pode tocar o Assistente (uma frase; vazia reprova). */
  razao: string;
  /**
   * Só para arquivos de `src/app` e `src/components`: número FIXO de linhas que contêm a palavra "Assistente". Ausente = zero.
   * Crescer ou encolher em silêncio reprova.
   */
  texto?: number;
};

/** `04-13b.ts`, `05-16.ts`: fase 4 ou 5, número de plano com dois dígitos e sufixo de letra opcional. */
const NOME_DE_PLANO = /^0[45]-\d{2}[a-z]?\.ts$/;
/** Arquivos que moram na pasta e não são listas de plano. */
const NOMES_DA_PASTA = new Set(["carregar.ts", "fase3.ts"]);

function ehEntrada(valor: unknown): valor is EntradaDeSuperficie {
  if (typeof valor !== "object" || valor === null) return false;
  const chaves = Object.keys(valor);
  if (chaves.some((chave) => !["arquivo", "razao", "texto"].includes(chave))) return false;
  const { arquivo, razao, texto } = valor as Record<string, unknown>;
  return (
    typeof arquivo === "string" &&
    typeof razao === "string" &&
    (texto === undefined || typeof texto === "number")
  );
}

/**
 * Lê por glob todos os `04-NN.ts` da pasta e devolve as entradas na ordem do nome do arquivo. Arquivo com nome inesperado, sem
 * lista como exportação padrão ou com item de forma errada FALHA ALTO (um arquivo mal nomeado nunca é ignorado em silêncio).
 * As mensagens citam só o nome do arquivo.
 */
export async function carregarEntradas(pasta: string): Promise<EntradaDeSuperficie[]> {
  const nomes = readdirSync(pasta).sort();
  const entradas: EntradaDeSuperficie[] = [];
  for (const nome of nomes) {
    if (NOMES_DA_PASTA.has(nome)) continue;
    if (!NOME_DE_PLANO.test(nome))
      throw new Error(`superficie: arquivo com nome inesperado na pasta de entradas: ${nome}`);
    const modulo = (await import(/* @vite-ignore */ join(pasta, nome))) as { default?: unknown };
    const lista = modulo.default;
    if (!Array.isArray(lista))
      throw new Error(`superficie: ${nome} não exporta uma lista por padrão`);
    for (const item of lista) {
      if (!ehEntrada(item))
        throw new Error(`superficie: ${nome} tem item que não é { arquivo, razao, texto? }`);
      entradas.push(item);
    }
  }
  return entradas;
}
