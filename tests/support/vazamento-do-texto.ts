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

/** Decodifica CADA sequência `%XX` válida por conta própria: um `%` solto ("100%") não abandona o resto do texto. */
function decodificar(t: string): string {
  return t.replace(/(?:%[0-9a-f]{2})+/gi, (corrida) => {
    try {
      return decodeURIComponent(corrida);
    } catch {
      return corrida; // bytes que não formam UTF-8 válido: fica o bruto
    }
  });
}

/**
 * Desfaz os escapes de texto do JSON e do JavaScript: `\uXXXX` (inclusive o par substituto) e `\xNN`. Um registro que serializa o texto
 * com tudo escapado ("a@b.invalid") é o MESMO vazamento, e a comparação sem este passo o deixava passar (06-47, achado do Codex).
 */
function desescapar(t: string): string {
  return t
    .replace(/\\u([0-9a-f]{4})/gi, (_m, h: string) => String.fromCharCode(Number.parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_m, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
}

/** Cada chave e cada texto de folha do valor serializável, separados (chave e valor de um JSON nunca se juntam num esqueleto só). */
function folhas(saida: unknown, acc: string[] = []): string[] {
  if (typeof saida === "string") acc.push(saida);
  else if (Array.isArray(saida)) for (const x of saida) folhas(x, acc);
  else if (saida && typeof saida === "object") {
    // Cada CHAVE é uma unidade própria (vazamento pode estar no nome do campo), separada do valor.
    for (const [k, x] of Object.entries(saida)) {
      acc.push(k);
      folhas(x, acc);
    }
  }
  return acc;
}

/** Troca a metade solta de um par substituto (fragmento cortado no meio de um emoji) por U+FFFD: `encodeURIComponent` lança nela. */
function semSubstitutoSolto(valor: string): string {
  return valor.replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    "�",
  );
}

/**
 * `true` se `valor` aparece em `saida` (qualquer coisa serializável) em QUALQUER forma: literal, sem distinção de caixa, em NFC, com o escape
 * do JSON, codificado na URL (também com `saida` decodificada) e, quando o valor tem pelo menos 8 letras/dígitos, o esqueleto alfanumérico.
 */
export function vazou(saida: unknown, valor: string): boolean {
  const texto = typeof saida === "string" ? saida : (JSON.stringify(saida) ?? "");
  // `JSON.stringify` escapa aspas e barras: o valor também passa pelo mesmo escape para a comparação ser justa.
  const escapado = JSON.stringify(valor).slice(1, -1);
  const alvos = [
    forma(texto),
    forma(decodificar(texto)),
    forma(desescapar(texto)),
    forma(decodificar(desescapar(texto))),
  ];
  const procurados = [
    forma(valor),
    forma(escapado),
    forma(encodeURIComponent(semSubstitutoSolto(valor))),
  ];
  if (alvos.some((alvo) => procurados.some((p) => p.length > 0 && alvo.includes(p)))) return true;
  const chave = esqueleto(valor);
  if (chave.length < MINIMO_DO_ESQUELETO) return false;
  // Texto puro: o esqueleto do texto inteiro (e do decodificado). Estrutura: o esqueleto de cada folha, nunca de chave com valor.
  const unidades =
    typeof saida === "string"
      ? [texto, decodificar(texto), desescapar(texto)]
      : folhas(saida).flatMap((f) => [f, decodificar(f), desescapar(f)]);
  return unidades.some((u) => esqueleto(u).includes(chave));
}
