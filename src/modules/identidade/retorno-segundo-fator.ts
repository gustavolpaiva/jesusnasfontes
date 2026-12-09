// Para onde o Admin volta depois de confirmar o segundo fator (plano 02-18, T-02-47). O parâmetro `retorno` vem da barra
// de endereço ou de um campo do formulário: é entrada NÃO confiável, e um retorno aberto seria redirecionamento aberto.
// Vale uma lista FECHADA de prefixos de caminho interno, validada no servidor, mais uma forma estrita para o resto do
// caminho. Tudo o que não for exatamente isso é ignorado, e o Admin cai na administração como sempre.

/** Prefixos aceitos. Para uma tela nova de administração voltar do segundo fator, o prefixo entra AQUI, de propósito. */
export const PREFIXOS_DE_RETORNO: readonly string[] = ["/admin/acervo/fichas/"];

/** Caminhos exatos aceitos (telas sem segmento depois do caminho): a lista de graus propostos (plano 02-21) e a fila de revisão do Mapa (plano 03-48) o painel do Assistente (plano 04-31b) a fila de Propostas de fonte (plano 05-18) e a fila de Retornos (plano 06-17). */
export const ROTAS_DE_RETORNO: readonly string[] = [
  "/admin/acervo/graus",
  "/admin/mapa/revisao",
  "/admin/assistente",
  "/admin/acervo/propostas",
  "/admin/retornos",
  "/admin/cadastro-aberto",
  "/admin/cadastros",
];

/** A moderação de cadastros também volta com o filtro que o Admin via: só os três valores conhecidos, a consulta inteira (plano 06-31). */
const FILTROS_DOS_CADASTROS: readonly string[] = ["aguardando", "aprovadas", "recusadas"].map(
  (f) => `/admin/cadastros?filtro=${f}`,
);

export const DESTINO_PADRAO = "/admin";

// O resto do caminho: um só segmento, letras minúsculas, dígitos, hífen, ponto, sublinhado e til (a forma de um slug).
// Nada de barra, barra invertida, `%`, `?`, `#`, `:`, espaço, controle ou não-ASCII.
const RESTO = /^[a-z0-9][a-z0-9._~-]{0,159}$/;

/** O caminho de retorno se for aceito; `null` caso contrário (nunca lança). */
export function retornoSeguro(valor: unknown): string | null {
  if (typeof valor !== "string" || valor.length === 0 || valor.length > 200) return null;
  if (ROTAS_DE_RETORNO.includes(valor) || FILTROS_DOS_CADASTROS.includes(valor)) return valor;
  const prefixo = PREFIXOS_DE_RETORNO.find((p) => valor.startsWith(p));
  if (!prefixo) return null;
  const resto = valor.slice(prefixo.length);
  if (!RESTO.test(resto)) return null;
  if (resto === "." || resto === "..") return null;
  return valor;
}

/** Destino depois de confirmar: o retorno aceito, ou a administração. */
export function destinoDepoisDoSegundoFator(valor: unknown): string {
  return retornoSeguro(valor) ?? DESTINO_PADRAO;
}

/** Endereço da tela do segundo fator que volta ao caminho dado (só se o caminho for aceito). */
export function enderecoDoSegundoFator(rota: string, retorno: string): string {
  const ok = retornoSeguro(retorno);
  return ok ? `${rota}?retorno=${encodeURIComponent(ok)}` : rota;
}
