// Passos da carga dos dados de REFERÊNCIA do Mapa (plano 03-17, D-17, D-18; MAPA-02, MAPA-03, MAPA-05): Pessoas, Lugares (com
// coordenada), eventos, falas de Jesus, lemas, pares versículo-lema e os versículos ausentes do grego crítico. Entram na lista
// `PASSOS_DE_CARGA` (passos.ts), depois de `conjuntos`, e rodam na MESMA transação do esqueleto (carregar.ts, plano 03-16).
//
// Contrato herdado do 03-16, valendo para cada passo daqui:
//   - com QUALQUER alvo `pular` (o banco tem uma geração mais nova que a deste build) o passo não lê nem escreve nada: um
//     build antigo nunca reescreve o dado novo;
//   - arquivo só por `ctx.lerArquivo`, que reconfere sha256 e tamanho contra o lock na hora da leitura. A única leitura fora
//     dele é o registro da origem MACULA (`data/mapa-origens/macula-sblgnt.yaml`: a lista fechada dos ausentes do grego), que
//     o lock não versiona; ela só pode REPROVAR a carga (é conferida contra o derivado travado, nunca grava por si);
//   - nenhuma rede; nada é apagado (só `insert ... on conflict do update ... where ... is distinct from` ou `do nothing`);
//   - o que um Admin ou outro plano escreve na mesma linha (`nome_pt`, `tem_forma_consagrada`, `genero`, `titulo_pt`,
//     `glosa_pt`) NÃO está nas colunas atualizadas aqui.
//
// Só rótulos, números de linha e chaves de versículo vão nas mensagens: nunca o valor de um dado (o lema grego fica nos
// bastidores, D-11).

import type pg from "pg";
import { z } from "zod";
import { transliterar } from "../../src/modules/mapa/transliteracao";
import { ehNfc } from "./grego";
import { lerOrigem, PASTA_ORIGENS } from "./origens";
import type { ContextoDeCarga, PassoDeCarga, ResultadoDoPasso } from "./passos";
import {
  conferirAusentes,
  ErroDeReferencia,
  type EstadoDeFala,
  ehEstadoDeFala,
  falaDoVersiculoExibido,
} from "./regras-de-referencia";

/** A Bíblia cuja correspondência de versificação diz que versículo mora dentro de outro (Mc 5:19 dentro de Mc 5:18). */
const CONJUNTO_DA_BIBLIA = "biblia-livre";
/** A origem do grego crítico: dela vem a lista fechada dos 11 ausentes. */
const ORIGEM_DO_GREGO = "macula-sblgnt";
/** O que o carregador da Bíblia escreve em `observacao` do versículo cujo texto vem dentro de outro. */
const PREFIXO_DA_OBSERVACAO = "texto dentro de ";
const LOTE = 1000;

const CHAVES = {
  pessoas: "mapa-derivados/theographic/pessoas.json",
  lugares: "mapa-derivados/theographic/lugares.json",
  eventos: "mapa-derivados/theographic/eventos.json",
  falas: "mapa-derivados/web-falas.tsv",
  lemas: "mapa-derivados/macula/lemas.tsv",
  pares: "mapa-derivados/macula/versiculo-lema.tsv",
  comGrego: "mapa-derivados/macula/versiculos-com-grego.txt",
  referenciaTransliteracao: "mapa-ia/transliteracao-referencia.tsv",
} as const;

// ───────────────────────── leitura e conferência dos derivados ─────────────────────────

export const falhar = (passo: string, mensagem: string): never => {
  throw new ErroDeReferencia(`${passo}: ${mensagem}`);
};

/** Até cinco chaves e a contagem do resto: a mensagem nunca cresce com o tamanho do dado. */
export const listar = (chaves: readonly (number | string)[]): string =>
  chaves.length <= 5
    ? chaves.join(", ")
    : `${chaves.slice(0, 5).join(", ")} (+${chaves.length - 5})`;

export function lerTexto(ctx: ContextoDeCarga, alvo: "derivados" | "ia", chave: string): string {
  const texto = ctx.lerArquivo(alvo, chave).toString("utf8");
  if (texto.includes("\r")) falhar("arquivo", `quebra de linha CR em ${chave}`);
  return texto;
}

/** Linhas de um TSV (sem cabeçalho), cada uma com exatamente `colunas` campos. */
export function lerTsv(texto: string, rotulo: string, colunas: number): string[][] {
  if (texto.length === 0) return [];
  if (!texto.endsWith("\n")) falhar(rotulo, "o arquivo não termina em quebra de linha");
  const linhas = texto.slice(0, -1).split("\n");
  return linhas.map((linha, i) => {
    const campos = linha.split("\t");
    if (campos.length !== colunas)
      falhar(rotulo, `linha ${i + 1} com ${campos.length} colunas (esperadas ${colunas})`);
    return campos;
  });
}

function chaveDeVersiculo(campo: string, rotulo: string, linha: number): number {
  if (!/^\d{8}$/.test(campo)) falhar(rotulo, `linha ${linha}: chave de versículo inválida`);
  return Number(campo);
}

export function lerJson<T extends z.ZodType>(
  texto: string,
  esquema: T,
  rotulo: string,
): z.infer<T> {
  let bruto: unknown;
  try {
    bruto = JSON.parse(texto);
  } catch {
    return falhar(rotulo, "JSON ilegível");
  }
  const r = esquema.safeParse(bruto);
  if (!r.success)
    return falhar(
      rotulo,
      `fora do contrato (${r.error.issues
        .slice(0, 3)
        .map((i) => i.path.map(String).join("."))
        .join("; ")})`,
    );
  return r.data;
}

export const idDoNo = z.string().regex(/^[a-z0-9_-]+$/);
const decimal = z.string().regex(/^-?\d{1,3}(\.\d+)?$/);
export const versiculoInteiro = z.number().int().min(1_001_001).max(66_999_999);

const esquemaPessoas = z.array(z.strictObject({ id: idDoNo, nome_en: z.string().min(1) }));
const esquemaLugares = z.array(
  z.strictObject({
    id: idDoNo,
    nome_en: z.string().min(1),
    latitude: decimal,
    longitude: decimal,
  }),
);
const esquemaEventos = z.array(
  z.strictObject({
    id: idDoNo,
    titulo_en: z.string().min(1),
    ordem: z.number().int(),
    versiculos: z.array(versiculoInteiro),
  }),
);

export function semRepeticao(ids: readonly string[], rotulo: string): void {
  if (new Set(ids).size !== ids.length) falhar(rotulo, "id repetido no derivado");
}

// ───────────────────────── o banco ─────────────────────────

/** Os versículos dos quatro evangelhos que o texto tem (`acervo.versiculo`). */
async function versiculosDosEvangelhos(tx: pg.Client): Promise<Set<number>> {
  const r = await tx.query<{ id: number }>(
    "select id from acervo.versiculo where livro between 40 and 43 order by id",
  );
  return new Set(r.rows.map((l) => l.id));
}

/** Roda a instrução em lotes de 1.000 linhas e conta o que entrou (`inserido`) e o que mudou. */
export async function emLotes<T>(
  tx: pg.Client,
  itens: readonly T[],
  sql: string,
  parametros: (lote: readonly T[]) => unknown[],
): Promise<{ inseridos: number; atualizados: number }> {
  let inseridos = 0;
  let atualizados = 0;
  for (let i = 0; i < itens.length; i += LOTE) {
    const r = await tx.query<{ inserido: boolean }>(sql, parametros(itens.slice(i, i + LOTE)));
    for (const linha of r.rows) {
      if (linha.inserido) inseridos++;
      else atualizados++;
    }
  }
  return { inseridos, atualizados };
}

function somar(resultado: ResultadoDoPasso, c: { inseridos: number; atualizados: number }): void {
  resultado.inseridos += c.inseridos;
  resultado.atualizados += c.atualizados;
}

/**
 * Nada é apagado, então uma relação que o banco tem e o derivado ATUAL não traz (um par que o MACULA corrigiu, um versículo que
 * saiu de um evento, um ausente que passou a ter grego) ficaria ao lado da correta sem ninguém ver. Cada passo de relação
 * conta essas linhas e as devolve como CONFLITO (código 3: a carga confirma o resto, e o build o tolera e o mostra), nunca
 * remove nem reprova a carga inteira. A mensagem traz só o rótulo e a contagem.
 */
async function avisarObsoletas(
  tx: pg.Client,
  resultado: ResultadoDoPasso,
  rotulo: string,
  sql: string,
  esperadas: ReadonlySet<string>,
  chave: (linha: Record<string, string | number>) => string,
): Promise<void> {
  const r = await tx.query<Record<string, string | number>>(sql);
  const obsoletas = r.rows.filter((linha) => !esperadas.has(chave(linha))).length;
  if (obsoletas > 0)
    resultado.conflitos.push(
      `${rotulo}: ${obsoletas} relação(ões) no banco que o derivado atual não traz (nada foi apagado)`,
    );
}

export type Corpo = (
  tx: pg.Client,
  ctx: ContextoDeCarga,
  resultado: ResultadoDoPasso,
) => Promise<void>;

/**
 * Um passo de referência. A guarda do `pular` mora AQUI, uma vez, para nenhum passo poder esquecê-la: com qualquer alvo
 * pulado o corpo nem é chamado.
 */
export function passo(nome: string, corpo: Corpo): PassoDeCarga {
  return {
    nome,
    async rodar(tx, ctx) {
      const resultado: ResultadoDoPasso & { avisos: string[] } = {
        inseridos: 0,
        atualizados: 0,
        conflitos: [],
        avisos: [],
      };
      const pulados = (["derivados", "ia"] as const).filter((a) => ctx.alvos[a].acao === "pular");
      if (pulados.length > 0) {
        resultado.avisos.push(
          `aviso: o passo ${nome} não tocou nada: o banco já tem o alvo ${pulados.join(", ")} mais novo que este build.`,
        );
        return resultado;
      }
      await corpo(tx, ctx, resultado);
      return resultado;
    },
  };
}

// ───────────────────────── os passos ─────────────────────────

const PASSO_PESSOAS = passo("pessoas", async (tx, ctx, resultado) => {
  const pessoas = lerJson(lerTexto(ctx, "derivados", CHAVES.pessoas), esquemaPessoas, "pessoas");
  semRepeticao(
    pessoas.map((p) => p.id),
    "pessoas",
  );
  somar(
    resultado,
    await emLotes(
      tx,
      pessoas,
      `insert into acervo.mapa_pessoa (id, nome_en)
       select * from unnest($1::text[], $2::text[])
       on conflict (id) do update set nome_en = excluded.nome_en
       where mapa_pessoa.nome_en is distinct from excluded.nome_en
       returning (xmax = 0) as inserido`,
      (lote) => [lote.map((p) => p.id), lote.map((p) => p.nome_en)],
    ),
  );
});

const PASSO_LUGARES = passo("lugares", async (tx, ctx, resultado) => {
  const lugares = lerJson(lerTexto(ctx, "derivados", CHAVES.lugares), esquemaLugares, "lugares");
  semRepeticao(
    lugares.map((l) => l.id),
    "lugares",
  );
  somar(
    resultado,
    await emLotes(
      tx,
      lugares,
      `insert into acervo.mapa_lugar (id, nome_en, latitude, longitude)
       select * from unnest($1::text[], $2::text[], $3::numeric[], $4::numeric[])
       on conflict (id) do update set nome_en = excluded.nome_en, latitude = excluded.latitude,
         longitude = excluded.longitude
       where (mapa_lugar.nome_en, mapa_lugar.latitude, mapa_lugar.longitude)
         is distinct from (excluded.nome_en, excluded.latitude, excluded.longitude)
       returning (xmax = 0) as inserido`,
      (lote) => [
        lote.map((l) => l.id),
        lote.map((l) => l.nome_en),
        lote.map((l) => l.latitude),
        lote.map((l) => l.longitude),
      ],
    ),
  );
});

const PASSO_EVENTOS = passo("eventos", async (tx, ctx, resultado) => {
  const eventos = lerJson(lerTexto(ctx, "derivados", CHAVES.eventos), esquemaEventos, "eventos");
  semRepeticao(
    eventos.map((e) => e.id),
    "eventos",
  );
  const texto = await versiculosDosEvangelhos(tx);
  const fora = [...new Set(eventos.flatMap((e) => e.versiculos).filter((v) => !texto.has(v)))].sort(
    (a, b) => a - b,
  );
  if (fora.length > 0) falhar("eventos", `versículo fora do texto: ${listar(fora)}`);

  somar(
    resultado,
    await emLotes(
      tx,
      eventos,
      `insert into acervo.mapa_evento (id, titulo_en, ordem)
       select * from unnest($1::text[], $2::text[], $3::int[])
       on conflict (id) do update set titulo_en = excluded.titulo_en, ordem = excluded.ordem
       where (mapa_evento.titulo_en, mapa_evento.ordem) is distinct from (excluded.titulo_en, excluded.ordem)
       returning (xmax = 0) as inserido`,
      (lote) => [lote.map((e) => e.id), lote.map((e) => e.titulo_en), lote.map((e) => e.ordem)],
    ),
  );
  const ligacoes = [
    ...new Map(
      eventos.flatMap((e) => e.versiculos.map((v) => [`${e.id}\t${v}`, [e.id, v] as const])),
    ).values(),
  ];
  somar(
    resultado,
    await emLotes(
      tx,
      ligacoes,
      `insert into acervo.mapa_evento_versiculo (evento_id, versiculo_id)
       select * from unnest($1::text[], $2::int[])
       on conflict do nothing
       returning (xmax = 0) as inserido`,
      (lote) => [lote.map((l) => l[0]), lote.map((l) => l[1])],
    ),
  );
  await avisarObsoletas(
    tx,
    resultado,
    "eventos",
    "select evento_id, versiculo_id from acervo.mapa_evento_versiculo",
    new Set(ligacoes.map((l) => `${l[0]}\t${l[1]}`)),
    (l) => `${l.evento_id}\t${l.versiculo_id}`,
  );
});

/** Os pares `[versículo que mora dentro, versículo que o hospeda]`, lidos da correspondência de versificação (Pitfall 6). */
async function mescladosDoTexto(
  tx: pg.Client,
  texto: ReadonlySet<number>,
): Promise<{ mesclado: number; hospedeiro: number }[]> {
  const linhas = await tx.query<{ versiculo_id: number; observacao: string }>(
    `select versiculo_id, observacao
       from acervo.correspondencia_versificacao
      where conjunto_id = $1 and observacao is not null and versiculo_id between 40000000 and 43999999
      order by versiculo_id`,
    [CONJUNTO_DA_BIBLIA],
  );
  const marcadores = linhas.rows.map((l) => {
    if (!l.observacao.startsWith(PREFIXO_DA_OBSERVACAO))
      falhar("falas", `correspondência com observação desconhecida: ${l.versiculo_id}`);
    return { mesclado: l.versiculo_id, marcador: l.observacao.slice(PREFIXO_DA_OBSERVACAO.length) };
  });
  if (marcadores.length === 0) return [];
  const hospedeiros = await tx.query<{ ref_externa: string; versiculo_id: number | null }>(
    `select ref_externa, versiculo_id from acervo.correspondencia_versificacao
      where conjunto_id = $1 and ref_externa = any($2::text[])`,
    [CONJUNTO_DA_BIBLIA, marcadores.map((m) => m.marcador)],
  );
  const porMarcador = new Map(hospedeiros.rows.map((h) => [h.ref_externa, h.versiculo_id]));
  return marcadores.map((m) => {
    const hospedeiro = porMarcador.get(m.marcador);
    if (hospedeiro === undefined || hospedeiro === null || !texto.has(hospedeiro))
      return falhar("falas", `versículo mesclado sem hospedeiro no texto: ${m.mesclado}`);
    return { mesclado: m.mesclado, hospedeiro };
  });
}

const PASSO_FALAS = passo("falas", async (tx, ctx, resultado) => {
  const linhas = lerTsv(lerTexto(ctx, "derivados", CHAVES.falas), "falas", 2);
  const proprio = new Map<number, EstadoDeFala>();
  for (const [i, [campoChave, estado]] of linhas.entries()) {
    const chave = chaveDeVersiculo(campoChave as string, "falas", i + 1);
    if (!ehEstadoDeFala(estado)) falhar("falas", `linha ${i + 1}: estado fora dos três valores`);
    if (proprio.has(chave)) falhar("falas", `versículo repetido: ${chave}`);
    proprio.set(chave, estado as EstadoDeFala);
  }

  const texto = await versiculosDosEvangelhos(tx);
  const foraDoTexto = [...proprio.keys()].filter((v) => !texto.has(v)).sort((a, b) => a - b);
  if (foraDoTexto.length > 0) falhar("falas", `versículo fora do texto: ${listar(foraDoTexto)}`);
  const semFala = [...texto].filter((v) => !proprio.has(v)).sort((a, b) => a - b);
  if (semFala.length > 0) falhar("falas", `versículo do texto sem fala: ${listar(semFala)}`);

  // O versículo exibido soma o seu estado com o de cada versículo que mora dentro dele; o que mora dentro guarda o próprio.
  const final = new Map(proprio);
  for (const { mesclado, hospedeiro } of await mescladosDoTexto(tx, texto)) {
    const doMesclado = proprio.get(mesclado);
    const doHospedeiro = final.get(hospedeiro);
    if (doMesclado === undefined || doHospedeiro === undefined)
      falhar("falas", `versículo mesclado sem fala: ${mesclado}`);
    final.set(
      hospedeiro,
      falaDoVersiculoExibido(doHospedeiro as EstadoDeFala, doMesclado as EstadoDeFala),
    );
  }

  somar(
    resultado,
    await emLotes(
      tx,
      [...final.entries()].sort((a, b) => a[0] - b[0]),
      `insert into acervo.mapa_fala (versiculo_id, estado)
       select * from unnest($1::int[], $2::text[])
       on conflict (versiculo_id) do update set estado = excluded.estado
       where mapa_fala.estado is distinct from excluded.estado
       returning (xmax = 0) as inserido`,
      (lote) => [lote.map((l) => l[0]), lote.map((l) => l[1])],
    ),
  );
});

/** Os lemas do derivado, na ordem do arquivo, em NFC e sem repetição. */
function lemasDoDerivado(ctx: ContextoDeCarga, rotulo: string): string[] {
  const linhas = lerTsv(lerTexto(ctx, "derivados", CHAVES.lemas), rotulo, 8);
  const lemas = linhas.map((campos, i) => {
    const lema = campos[0] as string;
    if (lema.length === 0) falhar(rotulo, `linha ${i + 1}: lema vazio`);
    if (!ehNfc(lema)) falhar(rotulo, `linha ${i + 1}: lema fora de NFC`);
    return lema;
  });
  if (new Set(lemas).size !== lemas.length) falhar(rotulo, "lema repetido no derivado");
  return lemas;
}

const PASSO_LEMAS = passo("lemas", async (tx, ctx, resultado) => {
  const lemas = lemasDoDerivado(ctx, "lemas");
  const referencia = new Map<string, string>();
  for (const [i, campos] of lerTsv(
    lerTexto(ctx, "ia", CHAVES.referenciaTransliteracao),
    "lemas (referência da transliteração)",
    2,
  ).entries()) {
    const lema = campos[0] as string;
    if (referencia.has(lema))
      falhar("lemas", `referência da transliteração repetida: linha ${i + 1}`);
    referencia.set(lema, campos[1] as string);
  }

  // A transliteração sai da função e é conferida contra a referência versionada: divergência (ou lema sem referência) reprova.
  const linhas = lemas.map((lema, i) => ({
    lema,
    transliteracao: transliterar(lema),
    linha: i + 1,
  }));
  const divergentes = linhas
    .filter((l) => referencia.get(l.lema) !== l.transliteracao)
    .map((l) => l.linha);
  if (divergentes.length > 0)
    falhar("lemas", `transliteração diverge da referência nas linhas ${listar(divergentes)}`);

  somar(
    resultado,
    await emLotes(
      tx,
      linhas,
      `insert into acervo.mapa_lema (id, transliteracao)
       select * from unnest($1::text[], $2::text[])
       on conflict (id) do update set transliteracao = excluded.transliteracao
       where mapa_lema.transliteracao is distinct from excluded.transliteracao
       returning (xmax = 0) as inserido`,
      (lote) => [lote.map((l) => l.lema), lote.map((l) => l.transliteracao)],
    ),
  );
});

const PASSO_PARES = passo("pares", async (tx, ctx, resultado) => {
  const lemas = new Set(lemasDoDerivado(ctx, "pares"));
  const texto = await versiculosDosEvangelhos(tx);
  const pares = new Map<string, readonly [number, string]>();
  for (const [i, campos] of lerTsv(
    lerTexto(ctx, "derivados", CHAVES.pares),
    "pares",
    2,
  ).entries()) {
    const versiculo = chaveDeVersiculo(campos[0] as string, "pares", i + 1);
    const lema = campos[1] as string;
    if (!texto.has(versiculo)) falhar("pares", `linha ${i + 1}: versículo fora do texto`);
    if (!lemas.has(lema)) falhar("pares", `linha ${i + 1}: lema fora de lemas.tsv`);
    pares.set(`${versiculo}\t${lema}`, [versiculo, lema]);
  }
  somar(
    resultado,
    await emLotes(
      tx,
      [...pares.values()],
      `insert into acervo.mapa_versiculo_lema (versiculo_id, lema_id)
       select * from unnest($1::int[], $2::text[])
       on conflict do nothing
       returning (xmax = 0) as inserido`,
      (lote) => [lote.map((p) => p[0]), lote.map((p) => p[1])],
    ),
  );
  await avisarObsoletas(
    tx,
    resultado,
    "pares",
    "select versiculo_id, lema_id from acervo.mapa_versiculo_lema",
    new Set(pares.keys()),
    (l) => `${l.versiculo_id}\t${l.lema_id}`,
  );
});

/** A lista fechada dos ausentes (`esperado.ausente_<chave>` do registro da origem do grego), com valor 0. */
function ausentesEsperados(pastaOrigens: string): number[] {
  const esperado = lerOrigem(ORIGEM_DO_GREGO, pastaOrigens).esperado ?? {};
  const lista: number[] = [];
  for (const [nome, valor] of Object.entries(esperado)) {
    const m = /^ausente_(\d{8})$/.exec(nome);
    if (!m) continue;
    if (valor !== 0) falhar("ausentes", `a origem diz que ${m[1]} tem grego`);
    lista.push(Number(m[1]));
  }
  if (lista.length === 0)
    falhar("ausentes", "a origem do grego não traz a lista fechada de ausentes");
  return lista.sort((a, b) => a - b);
}

function passoDosAusentes(pastaOrigens: string): PassoDeCarga {
  return passo("ausentes", async (tx, ctx, resultado) => {
    const comGrego: number[] = [];
    for (const [i, campos] of lerTsv(
      lerTexto(ctx, "derivados", CHAVES.comGrego),
      "ausentes",
      1,
    ).entries())
      comGrego.push(chaveDeVersiculo(campos[0] as string, "ausentes", i + 1));

    const conferido = conferirAusentes({
      versiculosDosEvangelhos: await versiculosDosEvangelhos(tx),
      comGrego,
      esperados: ausentesEsperados(pastaOrigens),
    });
    if (conferido.inesperados.length > 0)
      falhar(
        "ausentes",
        `versículo sem grego fora da lista fechada: ${listar(conferido.inesperados)}`,
      );
    if (conferido.esperadosComGrego.length > 0)
      falhar(
        "ausentes",
        `versículo da lista fechada que tem grego: ${listar(conferido.esperadosComGrego)}`,
      );
    if (conferido.esperadosForaDoTexto.length > 0)
      falhar(
        "ausentes",
        `versículo da lista fechada fora do texto: ${listar(conferido.esperadosForaDoTexto)}`,
      );
    if (conferido.comGregoForaDoTexto.length > 0)
      falhar(
        "ausentes",
        `versículo com grego fora do texto: ${listar(conferido.comGregoForaDoTexto)}`,
      );

    somar(
      resultado,
      await emLotes(
        tx,
        conferido.ausentes,
        `insert into acervo.mapa_grego_ausente (versiculo_id)
         select * from unnest($1::int[])
         on conflict do nothing
         returning (xmax = 0) as inserido`,
        (lote) => [lote],
      ),
    );
    await avisarObsoletas(
      tx,
      resultado,
      "ausentes",
      "select versiculo_id from acervo.mapa_grego_ausente",
      new Set(conferido.ausentes.map(String)),
      (l) => String(l.versiculo_id),
    );
  });
}

/**
 * Os sete passos de referência, na ordem da carga. `pastaOrigens` é só do registro da origem do grego (padrão: o versionado);
 * o teste aponta para uma pasta de fixture.
 */
export function criarPassosDeReferencia(
  opcoes: { pastaOrigens?: string } = {},
): readonly PassoDeCarga[] {
  return [
    PASSO_PESSOAS,
    PASSO_LUGARES,
    PASSO_EVENTOS,
    PASSO_FALAS,
    PASSO_LEMAS,
    PASSO_PARES,
    passoDosAusentes(opcoes.pastaOrigens ?? PASTA_ORIGENS),
  ];
}

export const PASSOS_DE_REFERENCIA: readonly PassoDeCarga[] = criarPassosDeReferencia();
