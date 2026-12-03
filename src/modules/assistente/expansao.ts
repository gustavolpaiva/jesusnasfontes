// Expansão ESTÁTICA da consulta pt para en (plano 03-62, T3.4, D-29). Função PURA: sem arquivo, sem rede, sem banco, sem
// modelo. O glossário (`pt: en`) é carregado por quem chama (o real vem do plano 64); a expansão por modelo e a comparação
// entre as duas são da Fase 4.
//
// A busca em inglês do Acervo (`fonte_paragrafo.tsv_en`) só acha texto inglês; a pergunta do Estudante vem em português.
// Cada palavra da consulta, sem acento e sem caixa, que estiver no glossário traz as suas traduções, ligadas por ` OR `
// (operador de `websearch_to_tsquery`). Palavra fora do glossário não traz nada: o glossário é a única fonte de termo inglês
// — exceto com a opção A-5 (`preservarTermosIngleses`), que preserva a palavra que a pergunta já traz em inglês.
// Nada aqui registra a consulta: ela é privada (PRIV-04, D-19).

/** `pt` para as traduções em inglês (uma ou várias). Chave e traduções são texto livre; a chave é normalizada na comparação. */
export type Glossario =
  | ReadonlyMap<string, string | readonly string[]>
  | Readonly<Record<string, string | readonly string[]>>;

export type ConsultaExpandida = { consultaPt: string; consultaEn: string };

/**
 * A-5 (revisão da Fase 3, §2; entra no plano 04-20): preservar na consulta em inglês a palavra da pergunta que já é
 * inglesa. DESLIGADA por padrão: com ela desligada o resultado é byte a byte o de antes, e a comparação medida no
 * 03-67 (medicoes/sp10-recall.md) continua reproduzível. O padrão só muda quando o SP-10 (plano 04-41) decidir.
 */
export type OpcoesDeExpansao = {
  preservarTermosIngleses?: boolean;
};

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
 *
 * `opcoes.preservarTermosIngleses` (A-5, DESLIGADA por padrão): com ela ligada, a palavra da pergunta que NÃO está no
 * glossário e é composta só de letras ASCII é considerada já inglesa e permanece na `consultaEn` além das traduções.
 * A heurística é declarada, não medida aqui: palavra portuguesa SEM acento também entra nela (é o custo de não ter
 * dicionário), e o SP-10 (plano 04-41) mede o braço próprio antes de o padrão mudar. O termo preservado passa pelo
 * mesmo `termoSeguro`: nunca vira operador de busca.
 */
export function expandirConsulta(
  consultaPt: string,
  glossario?: Glossario | null,
  opcoes?: OpcoesDeExpansao,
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
    if (opcoes?.preservarTermosIngleses === true && !indice.has(normalizar(palavra))) {
      // heurística A-5: fora do glossário e só de letras ASCII (a-z, sem acento) é considerada inglesa
      if (/^[a-z]+$/i.test(palavra)) {
        const propria = termoSeguro(palavra);
        if (propria !== "" && !vistos.has(propria)) {
          vistos.add(propria);
          termos.push(propria);
        }
      }
    }
  }
  return { consultaPt: original, consultaEn: termos.join(" OR ") };
}
