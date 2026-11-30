// Expansão ESTÁTICA da consulta pt para en (plano 03-62, T3.4, D-29). Função PURA: sem arquivo, sem rede, sem banco, sem
// modelo. O glossário (`pt: en`) é carregado por quem chama (o real vem do plano 64); a expansão por modelo e a comparação
// entre as duas são da Fase 4.
//
// A busca em inglês do Acervo (`fonte_paragrafo.tsv_en`) só acha texto inglês; a pergunta do Estudante vem em português.
// Cada palavra da consulta, sem acento e sem caixa, que estiver no glossário traz as suas traduções, ligadas por ` OR `
// (operador de `websearch_to_tsquery`). Palavra fora do glossário não traz nada: o glossário é a única fonte de termo inglês.
// Nada aqui registra a consulta: ela é privada (PRIV-04, D-19).

/** `pt` para as traduções em inglês (uma ou várias). Chave e traduções são texto livre; a chave é normalizada na comparação. */
export type Glossario =
  | ReadonlyMap<string, string | readonly string[]>
  | Readonly<Record<string, string | readonly string[]>>;

export type ConsultaExpandida = { consultaPt: string; consultaEn: string };

/** Minúscula e sem acento: "Crucificação" e "crucificacao" são a mesma palavra. */
function normalizar(palavra: string): string {
  return palavra
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

function palavrasDe(texto: string): string[] {
  return texto.split(/[^\p{L}\p{N}]+/u).filter((p) => p !== "");
}

/**
 * O termo inglês do glossário vira texto de busca, nunca operador: só letras, algarismos, espaço e apóstrofo ficam, e a palavra
 * `or` sozinha sai (`websearch_to_tsquery` a leria como OR). Termo que sobra vazio é descartado.
 */
function termoSeguro(termo: string): string {
  return termo
    .replace(/[^\p{L}\p{N} ']+/gu, " ")
    .split(/\s+/)
    .filter((p) => p !== "" && p.toLowerCase() !== "or")
    .join(" ");
}

function indexar(glossario: Glossario): Map<string, string[]> {
  const entradas: Iterable<readonly [string, string | readonly string[]]> =
    glossario instanceof Map ? glossario.entries() : Object.entries(glossario);
  const indice = new Map<string, string[]>();
  for (const [pt, en] of entradas) {
    const chave = normalizar(pt).trim();
    if (chave === "") continue;
    const atuais = indice.get(chave) ?? [];
    for (const t of typeof en === "string" ? [en] : en) atuais.push(t);
    indice.set(chave, atuais);
  }
  return indice;
}

/**
 * `glossario` ausente (`undefined` ou `null`) é a expansão DESLIGADA: a consulta em inglês é a própria consulta, sem tradução.
 * Com glossário, só entram os termos das palavras que ele conhece, na ordem das palavras da consulta e, dentro de cada uma, na
 * ordem do glossário, sem repetir termo. Entrada vazia (ou só de pontuação) devolve as duas consultas vazias.
 */
export function expandirConsulta(
  consultaPt: string,
  glossario?: Glossario | null,
): ConsultaExpandida {
  const palavras = palavrasDe(consultaPt);
  if (palavras.length === 0) return { consultaPt: "", consultaEn: "" };
  const original = consultaPt.trim();
  if (glossario === undefined || glossario === null) {
    return { consultaPt: original, consultaEn: original };
  }
  const indice = indexar(glossario);
  const vistos = new Set<string>();
  const termos: string[] = [];
  for (const palavra of palavras) {
    for (const bruto of indice.get(normalizar(palavra)) ?? []) {
      const termo = termoSeguro(bruto);
      if (termo === "" || vistos.has(termo)) continue;
      vistos.add(termo);
      termos.push(termo);
    }
  }
  return { consultaPt: original, consultaEn: termos.join(" OR ") };
}
