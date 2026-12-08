// Plano 05-33a (revisão cruzada, módulo r3 e instrumentos r4): O detector de vazamento do texto de uma Proposta. Um log, erro ou página que
// devolve o texto em outra caixa ("canario-..." em vez de "CANARIO-..."), em outra forma Unicode (e + U+0301 em vez de é), codificado na
// URL (%2F, em qualquer caixa) ou sem a pontuação e os espaços ("JAVASCRIPT:WINDOW.__PWN=1" por "javascript window pwn 1") é o MESMO
// vazamento, e a comparação literal (`not.toContain`) o deixava passar. UM detector para todos os consumidores da fase.

const forma = (t: string): string => t.normalize("NFC").toLowerCase();

/** Só letras e dígitos, sem acento nem caixa: o que sobra quando o vazamento troca separador, pontuação ou espaço. */
const esqueleto = (t: string): string =>
  t
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

/** Abaixo disto o esqueleto coincidiria com palavra comum: só a comparação por caixa, codificação e Unicode vale. */
const MINIMO_DO_ESQUELETO = 8;

function decodificar(t: string): string {
  try {
    return decodeURIComponent(t);
  } catch {
    return t; // `%` solto: segue só com o bruto
  }
}

/**
 * `true` se `valor` aparece em `saida` (qualquer coisa serializável) em QUALQUER forma: literal, sem distinção de caixa, em NFC, com o escape
 * do JSON, codificado na URL (também com `saida` decodificada) e, quando o valor tem pelo menos 8 letras/dígitos, o esqueleto alfanumérico.
 */
export function vazou(saida: unknown, valor: string): boolean {
  const texto = typeof saida === "string" ? saida : (JSON.stringify(saida) ?? "");
  // `JSON.stringify` escapa aspas e barras: o valor também passa pelo mesmo escape para a comparação ser justa.
  const escapado = JSON.stringify(valor).slice(1, -1);
  const alvos = [forma(texto), forma(decodificar(texto))];
  const procurados = [forma(valor), forma(escapado), forma(encodeURIComponent(valor))];
  if (alvos.some((alvo) => procurados.some((p) => p.length > 0 && alvo.includes(p)))) return true;
  const chave = esqueleto(valor);
  return (
    chave.length >= MINIMO_DO_ESQUELETO && alvos.some((alvo) => esqueleto(alvo).includes(chave))
  );
}
