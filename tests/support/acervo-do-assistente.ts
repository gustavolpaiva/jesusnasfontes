import type pg from "pg";
import { expect } from "vitest";

// Semente do Acervo para os testes da recuperação do Assistente (planos 03-61 e 03-62, D-27, D-35, ASST-11). Extraída do teste da
// função `acervo.recuperar_trechos` SEM mudar o que ele afirma: o mesmo cenário (Fontes integrais publicada e não publicada, fichas
// verificada, em rascunho, revisada por IA e com verificação velha, Citações só propostas) e o mesmo gerador de palavras.
// Todo valor sintético: nenhum texto, nome ou endereço real.

export const MARCA_PT = "marcadorpt";
export const MARCA_EN = "marcadoren";
export const PT = ["zangarilho", "mirabolante", "pindaiba", "xexelento", "bajulador", "quebranto"];
export const EN = ["quixotic", "zephyr", "lugubrious", "sesquipedalian", "nefarious", "pernicious"];

/** Gerador determinístico (mulberry32): a semente fixa torna os termos e os textos reproduzíveis. */
export function sorteio(semente: number): () => number {
  let s = semente >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Um só gerador por arquivo de teste (o módulo é carregado uma vez por arquivo): a ordem dos sorteios é a de antes da extração.
const aleatorio = sorteio(20261129);
export const palavras = (lista: string[], n: number) =>
  Array.from({ length: n }, () => lista[Math.floor(aleatorio() * lista.length)] as string);

/** Identificadores semeados, por papel no cenário. */
export type IdsSemeados = {
  integralPublicada: string[];
  integralNaoPublicada: string;
  fichaVerificada: string[];
  fichaRascunho: string;
  fichaRevisadaPorIa: string;
  fichaVerificacaoVelha: string;
  paragrafosCitadosSemAprovacao: string[];
  itensCitadosSemAprovacao: string[];
};

export type Conexoes = { carga: pg.Client; migra: pg.Client };

export async function semearIntegral(
  { carga }: Pick<Conexoes, "carga">,
  slug: string,
  publicada: boolean,
  secoes: { resumo: string[]; paragrafos: string[][] }[],
): Promise<{ fonte: string; secoes: string[]; paragrafos: string[] }> {
  const f = await carga.query<{ id: string }>(
    `insert into acervo.fonte (slug, titulo, nivel, tipo_texto, idioma, licenca, origem_url, origem_nome, publicada)
     values ($1, $2, 'primaria', 'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/texto', 'Origem de Teste', $3)
     returning id`,
    [slug, `Texto ${slug}`, publicada],
  );
  const fonte = (f.rows[0] as { id: string }).id;
  const idsSecao: string[] = [];
  const idsPar: string[] = [];
  for (const [i, s] of secoes.entries()) {
    const secaoId = `${slug}/s${i + 1}`;
    await carga.query(
      `insert into acervo.fonte_secao (id, fonte_id, slug, ordem, titulo, resumo_pt)
       values ($1, $2, $3, $4, $5, $6)`,
      [secaoId, fonte, `s${i + 1}`, i + 1, `Seção ${i + 1}`, `${s.resumo.join(" ")} ${MARCA_PT}`],
    );
    idsSecao.push(secaoId);
    for (const [j, p] of s.paragrafos.entries()) {
      const parId = `${slug}/s${i + 1}/p${j + 1}`;
      await carga.query(
        `insert into acervo.fonte_paragrafo (id, secao_id, ordem, ref, idioma, texto)
         values ($1, $2, $3, $4, 'en', $5)`,
        [
          parId,
          secaoId,
          j + 1,
          `${i + 1}.${j + 1}`,
          `Texto em inglês: ${p.join(" ")} ${MARCA_EN}.`,
        ],
      );
      idsPar.push(parId);
    }
  }
  return { fonte, secoes: idsSecao, paragrafos: idsPar };
}

export async function semearFicha(
  { carga, migra }: Conexoes,
  slug: string,
): Promise<{ id: string; item: string; hash: string }> {
  const f = await carga.query<{ id: string }>(
    `insert into acervo.fonte (slug, titulo, autor, nivel, tipo_texto, idioma, obra_protegida, publicada)
     values ($1, $2, 'Autora de Teste', 'academica', 'ficha', 'en', true, false) returning id`,
    [slug, `Obra ${slug}`],
  );
  const id = (f.rows[0] as { id: string }).id;
  await carga.query(
    `insert into acervo.ficha (fonte_id, edicao_consultada, ano, editora, tese_pt, idioma_trechos, conteudo_hash)
     values ($1, '1ª edição de teste', 2001, 'Editora de Teste', $2, 'en', $3)`,
    [id, `Tese de teste ${palavras(PT, 3).join(" ")} ${MARCA_PT}.`, "a".repeat(64)],
  );
  const item = `${slug}/argumento-1`;
  await carga.query(
    `insert into acervo.ficha_item (id, ficha_id, tipo, ordem, texto_pt, pagina_inicio, pagina_fim, confianca, conteudo_hash)
     values ($1, $2, 'argumento', 1, $3, 10, 10, 'media', $4)`,
    [item, id, `Argumento de teste ${palavras(PT, 3).join(" ")} ${MARCA_PT}.`, "b".repeat(64)],
  );
  // O hash do conteúdo é calculado pelo banco (0018): o teste lê o valor vigente.
  const h = await migra.query<{ conteudo_hash: string }>(
    "select conteudo_hash from acervo.ficha where fonte_id = $1",
    [id],
  );
  return { id, item, hash: (h.rows[0] as { conteudo_hash: string }).conteudo_hash };
}

/**
 * O cenário inteiro do plano 03-61: texto integral (duas Fontes publicadas, uma NÃO publicada), fichas (duas verificadas por
 * humano, uma em rascunho, uma publicada como revisada por IA e uma cuja verificação ficou velha) e duas Citações só propostas.
 * `carga` e `migra` são clientes dos papéis de mesmo nome.
 */
export async function semearAcervoDoAssistente(c: Conexoes): Promise<IdsSemeados> {
  const { carga, migra } = c;
  const pub1 = await semearIntegral(c, "integral-publicada-a", true, [
    { resumo: palavras(PT, 3), paragrafos: [palavras(EN, 3), palavras(EN, 3)] },
    { resumo: palavras(PT, 3), paragrafos: [palavras(EN, 3)] },
  ]);
  const pub2 = await semearIntegral(c, "integral-publicada-b", true, [
    { resumo: palavras(PT, 3), paragrafos: [palavras(EN, 3), palavras(EN, 3)] },
  ]);
  const naoPub = await semearIntegral(c, "integral-nao-publicada", false, [
    { resumo: palavras(PT, 3), paragrafos: [palavras(EN, 3), palavras(EN, 3)] },
  ]);

  const v1 = await semearFicha(c, "ficha-verificada-a");
  const v2 = await semearFicha(c, "ficha-verificada-b");
  const rascunho = await semearFicha(c, "ficha-rascunho");
  const ia = await semearFicha(c, "ficha-revisada-por-ia");
  const velha = await semearFicha(c, "ficha-verificacao-velha");
  for (const f of [v1, v2]) {
    await migra.query(
      "insert into acervo.verificacao_ficha (ficha_id, ficha_hash) values ($1, $2)",
      [f.id, f.hash],
    );
  }
  await migra.query("insert into acervo.verificacao_ficha (ficha_id, ficha_hash) values ($1, $2)", [
    velha.id,
    velha.hash,
  ]);
  await carga.query(
    "update acervo.ficha set tese_pt = tese_pt || ' alterada' where fonte_id = $1",
    [velha.id],
  );
  // A marca de IA nasce pela função real do banco, como o passo do build a grava.
  const marca = await carga.query<{ r: string }>(
    "select acervo.publicar_ficha_revisada_por_ia($1::uuid, $2, 1) as r",
    [ia.id, ia.hash],
  );
  expect((marca.rows[0] as { r: string }).r).toBe("marcada");

  // Citações só PROPOSTAS (nenhuma aprovação humana existe): apontam para o que o Estudante não leria.
  await carga.query(
    "insert into acervo.afirmacao (id, texto, texto_hash) values ('afirmacao-sem-aprovacao', 'Afirmação de teste.', $1)",
    ["c".repeat(64)],
  );
  await carga.query(
    "insert into acervo.citacao (afirmacao_id, fonte_paragrafo_id, trecho, idioma, ordem) values ('afirmacao-sem-aprovacao', $1, null, 'en', 1)",
    ["integral-nao-publicada/s1/p1"],
  );
  await carga.query(
    "insert into acervo.citacao (afirmacao_id, ficha_item_id, trecho, idioma, ordem) values ('afirmacao-sem-aprovacao', $1, null, 'pt', 2)",
    [rascunho.item],
  );
  return {
    integralPublicada: [pub1.fonte, pub2.fonte],
    integralNaoPublicada: naoPub.fonte,
    fichaVerificada: [v1.id, v2.id],
    fichaRascunho: rascunho.id,
    fichaRevisadaPorIa: ia.id,
    fichaVerificacaoVelha: velha.id,
    paragrafosCitadosSemAprovacao: ["integral-nao-publicada/s1/p1"],
    itensCitadosSemAprovacao: [rascunho.item],
  };
}
