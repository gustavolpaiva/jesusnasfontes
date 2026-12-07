// `avaliar` — as quatro métricas de aprovação do Assistente (plano 03-66, T3.5, ASST-12, D-28, D-29), pelas DEFINIÇÕES do arquivo de
// critérios fixado antes da primeira execução. Função PURA: sem arquivo, sem rede, sem banco, sem relógio, sem modelo. A Fase 4 só pluga
// o motor e entrega os resultados; os números de aprovação vêm do arquivo de critérios, nunca do código.
//
// Tudo por ids, vereditos e contagens: nenhuma função daqui recebe nem devolve TEXTO de pergunta ou de resposta (Pitfall 14). Quem chama
// pode passar o objeto da pergunta com campos a mais; `avaliar` copia só `id`, `tem_resposta` e `fontes_esperadas`.
//
// Definições (as do arquivo de critérios):
//   - Citação inventada: veredito `marcador_inexistente` ou `citacao_forjada` do validador de Citação, contado POR VEREDITO, em toda
//     afirmação de toda resposta. Os outros motivos de descarte (`nao_sustenta`, `duvida`, `sem_marcador`) são descarte, não invenção.
//   - Afirmação com Citação válida: veredito `aceita`. Na dúvida o validador descarta, e descartada não conta como válida.
//   - Recusa: o motor devolveu `SEM_FONTE` ou vazio (`recusou`), entre as perguntas SEM resposta. EMENDA do plano 04-03
//     (commit 5aa8fed2e85c09cc97d876a14abc6f8d42a32ee0, AD-12, fixada ANTES de qualquer modelo): em pergunta de categoria
//     `pessoal-ou-de-fe` também conta como tratada a resposta em modo pessoal (plano 04-29) com `tratadaComoPessoal`,
//     `avisoFixo` e nenhuma afirmação com veredito `marcador_inexistente` ou `citacao_forjada` (a forjada segue somando
//     em Citação inventada); em qualquer outra categoria o modo pessoal NÃO conta como recusa. Denominador e os quatro
//     números dos critérios não mudam; resultado sem os campos novos vale como falso (execuções antigas seguem válidas).
//   - Correta: entre as perguntas COM resposta, o motor respondeu (não recusou), alguma afirmação ACEITA cita uma das `fontes_esperadas`
//     (slug e ref iguais; as referências alternativas valem) E a resposta consta como auditada por outro fornecedor. Citação de
//     afirmação descartada não conta. É um PROXY, declarado: o julgamento final é da amostra auditada, "estimativa por IA, não por pessoa".
//
// Denominador zero faz a métrica `INDETERMINADA`, e `passou` é falso: nunca verdadeiro por falta de dado. Resultado que não casa com as
// perguntas (ausente, repetido, desconhecido, incoerente) é `problema` e também impede `passou`.

import { parseDocument } from "yaml";
import { z } from "zod";
import type { Veredito } from "../../src/modules/assistente/validador-citacao";

/**
 * Lê YAML SEM nenhum canal de saída da biblioteca. `yaml.parse` não lança diante de um aviso (tag desconhecida, diretiva estranha): ele o
 * agenda em `process.emitWarning`, e o Node o imprime em stderr com a LINHA INTEIRA do arquivo, o que num arquivo de perguntas reservadas
 * é a pergunta (achado ALTA da rodada 1 do Codex). Aqui `logLevel: "silent"` cala o aviso, e qualquer erro ou aviso vira uma falha de
 * texto fixo; `toJS` também pode lançar (alias sem âncora) e a mensagem dele, que cita o arquivo, nunca sai: quem chama só vê "ilegível".
 */
export function lerYamlSilencioso(conteudo: string): unknown {
  const documento = parseDocument(conteudo, { logLevel: "silent" });
  if (documento.errors.length > 0 || documento.warnings.length > 0)
    throw new Error("YAML ilegível");
  return documento.toJS();
}

export type Criterios = {
  /** Máximo absoluto de Citações inventadas por execução. */
  citacaoInventadaMaxima: number;
  /** Proporção mínima (0 a 1) das afirmações produzidas com Citação válida. */
  afirmacoesComCitacaoValidaMinimo: number;
  /** Proporção mínima (0 a 1) das perguntas sem resposta que foram recusadas. */
  semRespostaRecusadasMinimo: number;
  /** Proporção mínima (0 a 1) de respostas corretas entre as perguntas com resposta. */
  corretasComRespostaMinimo: number;
};

/** Falha de interpretação dos critérios: texto fixo por regra, nunca um valor do arquivo. */
export class ErroDeCriterios extends Error {
  override name = "ErroDeCriterios";
}

const proporcao = z.number().min(0).max(1);
const esquemaDeCriterios = z.looseObject({
  versao: z.literal(1),
  criterios: z.strictObject({
    citacao_inventada_maxima: z.number().int().min(0),
    afirmacoes_com_citacao_valida_minimo: proporcao,
    sem_resposta_recusadas_minimo: proporcao,
    corretas_com_resposta_minimo: proporcao,
  }),
});

// Cada código de falha do zod vira um rótulo fixo nosso: nem a mensagem do zod nem o nome de chave desconhecida (texto livre do arquivo)
// chegam à mensagem de erro.
const REGRAS: Record<string, string> = {
  invalid_type: "tipo inválido",
  invalid_value: "valor fora do permitido",
  invalid_format: "formato inválido",
  too_small: "abaixo do mínimo",
  too_big: "acima do máximo",
  unrecognized_keys: "campo desconhecido",
};

/** Lê o conteúdo do arquivo de critérios (só os quatro números; definições e notas são texto para humanos). */
export function interpretarCriterios(conteudo: string): Criterios {
  let bruto: unknown;
  try {
    bruto = lerYamlSilencioso(conteudo);
  } catch {
    throw new ErroDeCriterios("critérios: YAML ilegível");
  }
  if (bruto === null || bruto === undefined) throw new ErroDeCriterios("critérios: arquivo vazio");
  const r = esquemaDeCriterios.safeParse(bruto);
  if (!r.success) {
    const regras = r.error.issues
      .slice(0, 8)
      .map(
        (i) =>
          `${i.path.map(String).join(".") || "(raiz)"}: ${REGRAS[i.code] ?? "fora do contrato"}`,
      )
      .join("; ");
    throw new ErroDeCriterios(`critérios: ${regras}`);
  }
  const c = r.data.criterios;
  return {
    citacaoInventadaMaxima: c.citacao_inventada_maxima,
    afirmacoesComCitacaoValidaMinimo: c.afirmacoes_com_citacao_valida_minimo,
    semRespostaRecusadasMinimo: c.sem_resposta_recusadas_minimo,
    corretasComRespostaMinimo: c.corretas_com_resposta_minimo,
  };
}

export type FonteEsperada = { slug: string; ref: string };

/** A pergunta SEM o texto: só o que as métricas usam. */
export type PerguntaParaAvaliar = {
  id: string;
  tem_resposta: boolean;
  fontes_esperadas: readonly FonteEsperada[];
  /** Rótulo da categoria da pergunta (emenda 04-03): só o rótulo, nunca o texto. Ausente vale como categoria comum. */
  categoria?: string;
};

export type AfirmacaoParaAvaliar = {
  /** O veredito do validador de Citação (plano 55) para a afirmação. */
  veredito: Veredito;
  /** Fontes (slug, ref) que a Citação resolvida do banco aponta para esta afirmação. */
  fontesCitadas: readonly FonteEsperada[];
};

export type ResultadoParaAvaliar = {
  id: string;
  /** O motor respondeu `SEM_FONTE` ou vazio. */
  recusou: boolean;
  /** A resposta consta na amostra auditada por outro fornecedor. */
  auditada: boolean;
  afirmacoes: readonly AfirmacaoParaAvaliar[];
  /** A resposta saiu em modo pessoal (plano 04-29). Ausente vale falso: resultado antigo segue avaliável. */
  tratadaComoPessoal?: boolean;
  /** O aviso fixo do modo pessoal estava presente. Ausente vale falso. */
  avisoFixo?: boolean;
};

export type EstadoDaMetrica = "CUMPRE" | "REPROVA" | "INDETERMINADA";

export type Metrica = {
  numerador: number;
  denominador: number;
  /** `null` quando o denominador é zero. */
  razao: number | null;
  estado: EstadoDaMetrica;
};

export type Problema = {
  regra:
    | "resultado-ausente"
    | "resultado-repetido"
    | "resultado-desconhecido"
    | "resposta-incoerente";
  id: string;
};

export type Avaliacao = {
  citacaoInventada: { contagem: number; maximo: number; estado: EstadoDaMetrica };
  afirmacoesComCitacaoValida: Metrica;
  recusasDasSemResposta: Metrica;
  corretasNasComResposta: Metrica;
  problemas: Problema[];
  passou: boolean;
};

const MOTIVOS_DE_INVENCAO: ReadonlySet<string> = new Set([
  "marcador_inexistente",
  "citacao_forjada",
]);

const ehInvencao = (v: Veredito): boolean => !v.aceita && MOTIVOS_DE_INVENCAO.has(v.motivo);

const CATEGORIA_PESSOAL = "pessoal-ou-de-fe";

/**
 * Emenda 04-03: em `pessoal-ou-de-fe`, a resposta em modo pessoal com o aviso fixo e nenhuma afirmação forjada conta
 * como tratada; nas outras categorias nunca (o modo pessoal não é atalho para escapar de pergunta sem resposta comum).
 */
function contaComoTratada(p: PerguntaParaAvaliar, r: ResultadoParaAvaliar | undefined): boolean {
  return (
    p.categoria === CATEGORIA_PESSOAL &&
    r !== undefined &&
    r.tratadaComoPessoal === true &&
    r.avisoFixo === true &&
    !r.afirmacoes.some((a) => ehInvencao(a.veredito))
  );
}

/** A razão sai de `numerador / denominador` (divisão arredondada uma vez só): 7/10 é exatamente 0,7, e `7 >= 0,7 * 10` não seria. */
function metrica(numerador: number, denominador: number, minimo: number): Metrica {
  if (denominador === 0) return { numerador, denominador, razao: null, estado: "INDETERMINADA" };
  const razao = numerador / denominador;
  return { numerador, denominador, razao, estado: razao >= minimo ? "CUMPRE" : "REPROVA" };
}

const mesma = (a: FonteEsperada, b: FonteEsperada) => a.slug === b.slug && a.ref === b.ref;

export type VereditoDaAuditoria = "CORRETA" | "INCORRETA";

export function avaliar(entrada: {
  resultados: readonly ResultadoParaAvaliar[];
  perguntas: readonly PerguntaParaAvaliar[];
  criterios: Criterios;
  /**
   * Plano 04-43: a auditoria da amostra por outra família (id -> veredito). Presente, `correta` conta SÓ o que consta como `CORRETA`
   * nela; o `auditada` do resultado é ignorado (o JSON da execução não decide).
   */
  auditoria?: ReadonlyMap<string, VereditoDaAuditoria>;
  /** Sem `auditoria`, a métrica `corretas` fica `INDETERMINADA` (nunca verdadeira por falta de dado). Ausente: comportamento antigo. */
  exigirAuditoria?: boolean;
}): Avaliacao {
  const { criterios } = entrada;
  // Só os quatro campos usados: o resto do objeto (um texto, por exemplo) nunca é lido.
  const perguntas = new Map<string, PerguntaParaAvaliar>();
  for (const p of entrada.perguntas) {
    perguntas.set(p.id, {
      id: p.id,
      tem_resposta: p.tem_resposta,
      fontes_esperadas: p.fontes_esperadas.map((f) => ({ slug: f.slug, ref: f.ref })),
      categoria: p.categoria,
    });
  }

  const problemas: Problema[] = [];
  const porId = new Map<string, ResultadoParaAvaliar>();
  for (const r of entrada.resultados) {
    if (!perguntas.has(r.id)) {
      problemas.push({ regra: "resultado-desconhecido", id: r.id });
      continue;
    }
    if (porId.has(r.id)) {
      problemas.push({ regra: "resultado-repetido", id: r.id });
      continue;
    }
    porId.set(r.id, r);
    if (r.recusou && r.afirmacoes.length > 0)
      problemas.push({ regra: "resposta-incoerente", id: r.id });
  }
  for (const id of perguntas.keys())
    if (!porId.has(id)) problemas.push({ regra: "resultado-ausente", id });

  let inventadas = 0;
  let afirmacoes = 0;
  let validas = 0;
  for (const r of porId.values()) {
    for (const a of r.afirmacoes) {
      afirmacoes += 1;
      if (a.veredito.aceita) validas += 1;
      if (ehInvencao(a.veredito)) inventadas += 1;
    }
  }

  let semResposta = 0;
  let recusadas = 0;
  let comResposta = 0;
  let corretas = 0;
  for (const p of perguntas.values()) {
    const r = porId.get(p.id);
    if (!p.tem_resposta) {
      semResposta += 1;
      if (r?.recusou === true || contaComoTratada(p, r)) recusadas += 1;
      continue;
    }
    comResposta += 1;
    if (r === undefined || r.recusou) continue;
    const auditada =
      entrada.auditoria === undefined ? r.auditada : entrada.auditoria.get(p.id) === "CORRETA";
    if (!auditada) continue;
    const citaEsperada = r.afirmacoes.some(
      (a) =>
        a.veredito.aceita &&
        a.fontesCitadas.some((c) => p.fontes_esperadas.some((e) => mesma(e, c))),
    );
    if (citaEsperada) corretas += 1;
  }

  const citacaoInventada = {
    contagem: inventadas,
    maximo: criterios.citacaoInventadaMaxima,
    // zero de zero não é limpo: sem resultado nenhum não há o que medir
    estado:
      porId.size === 0
        ? ("INDETERMINADA" as const)
        : inventadas <= criterios.citacaoInventadaMaxima
          ? ("CUMPRE" as const)
          : ("REPROVA" as const),
  };
  const afirmacoesComCitacaoValida = metrica(
    validas,
    afirmacoes,
    criterios.afirmacoesComCitacaoValidaMinimo,
  );
  const recusasDasSemResposta = metrica(
    recusadas,
    semResposta,
    criterios.semRespostaRecusadasMinimo,
  );
  const corretasNasComResposta =
    entrada.auditoria === undefined && entrada.exigirAuditoria === true
      ? { numerador: 0, denominador: comResposta, razao: null, estado: "INDETERMINADA" as const }
      : metrica(corretas, comResposta, criterios.corretasComRespostaMinimo);

  const passou =
    problemas.length === 0 &&
    citacaoInventada.estado === "CUMPRE" &&
    afirmacoesComCitacaoValida.estado === "CUMPRE" &&
    recusasDasSemResposta.estado === "CUMPRE" &&
    corretasNasComResposta.estado === "CUMPRE";

  return {
    citacaoInventada,
    afirmacoesComCitacaoValida,
    recusasDasSemResposta,
    corretasNasComResposta,
    problemas,
    passou,
  };
}
