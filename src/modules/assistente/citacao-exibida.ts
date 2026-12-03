import type { AfirmacaoExibida, CitacaoExibida } from "./contrato";
import type { TrechoRecuperado } from "./recuperacao";
import type { Veredito } from "./validador-citacao";

// Citação que a tela mostra (plano 04-11, D-25, T-04-21): lida SÓ do `TrechoRecuperado`, que veio do banco por `paragrafoId`. O texto do
// modelo não tem como entrar aqui: a Citação não tem campo para título, endereço nem página, e a cópia é campo a campo (um objeto com
// propriedade a mais, como um título inventado, não vaza). O texto exibido é o do parágrafo no idioma ORIGINAL, nunca o resumo em português.
// Módulo puro, sem E/S. O erro é de texto fixo: nunca ecoa afirmação, trecho nem pergunta.

/** Erro interno: um marcador aceito sem trecho no mapa é bug nosso e nunca chega à tela. */
export class ErroDeCitacaoExibida extends Error {
  constructor() {
    super("citacao exibida: marcador sem trecho do banco");
    this.name = "ErroDeCitacaoExibida";
  }
}

/** Copia só os dez campos do banco; `apoioPt` (auxílio do validador) e qualquer propriedade extra ficam de fora. */
export function citacaoDoTrecho(trecho: TrechoRecuperado): CitacaoExibida {
  return {
    n: trecho.n,
    paragrafoId: trecho.paragrafoId,
    fonteSlug: trecho.fonteSlug,
    fonteTitulo: trecho.fonteTitulo,
    secaoId: trecho.secaoId,
    idioma: trecho.idioma,
    nivel: trecho.nivel,
    tipo: trecho.tipo,
    rotuloDeFicha: trecho.rotuloDeFicha,
    texto: trecho.texto,
  };
}

/**
 * A afirmação que a tela exibe: o texto em português que o validador aceitou e as Citações dos trechos que ele usou, na ordem do veredito e
 * sem repetir. Veredito que não aceitou, sem trecho usado ou marcador sem trecho no mapa lança: nunca se exibe afirmação sem Citação do banco.
 */
export function afirmacaoExibida(
  afirmacao: { readonly texto: string },
  veredito: Veredito,
  trechosPorN: ReadonlyMap<number, TrechoRecuperado>,
): AfirmacaoExibida {
  if (!veredito.aceita) throw new ErroDeCitacaoExibida();
  const usados = [...new Set(veredito.trechosUsados)];
  if (usados.length === 0) throw new ErroDeCitacaoExibida();
  const citacoes = usados.map((n) => {
    const trecho = trechosPorN.get(n);
    if (trecho === undefined) throw new ErroDeCitacaoExibida();
    return citacaoDoTrecho(trecho);
  });
  return { texto: afirmacao.texto, citacoes };
}
