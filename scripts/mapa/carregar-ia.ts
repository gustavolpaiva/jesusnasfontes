// Passos da carga dos DADOS DE IA do Mapa (plano 03-29, D-04, D-05, D-12, D-13, D-14, D-15, D-36; MAPA-03, MAPA-04, MAPA-05, MAPA-08):
// as seções de Robertson, o vocabulário de Temas, os nomes em português, o dicionário palavra-lema, as Ligações de Tema e as
// Paralelas de Robertson. Entram em `PASSOS_DE_CARGA` (passos.ts) depois dos passos de referência (que carregam os nós, os lemas
// e as chaves de versículo que estes citam) e rodam na MESMA transação do esqueleto (carregar.ts, plano 03-16).
//
// Contrato herdado do 03-16, do 03-17 e do 03-18, valendo para cada passo daqui:
//   - `passo()` (carregar-referencia.ts): com QUALQUER alvo `pular` o corpo nem é chamado (zero arquivo, zero consulta): um build
//     antigo nunca reescreve o dado novo;
//   - arquivo só por `ctx.lerArquivo` (reconfere sha256 e tamanho contra o lock); nenhuma rede;
//   - nada é apagado: só `insert ... on conflict do update ... where ... is distinct from` e `update` das colunas de IA;
//   - toda Ligação passa por `aplicarLote` (aplicar-ligacao.ts), a única porta, que NUNCA toca uma Ligação removida ou corrigida
//     pelo Admin (conflito, código 3), nunca muda `exibir` de uma confirmada e nunca escreve estado de revisão: a Ligação inferida
//     nasce `nao_revisada` e só o Admin (com segundo fator) a muda (D-04, D-06). A `chave_natural` é a do plano 03-18, intacta.
//
// A visibilidade do Tema é decidida AQUI, dentro do passo, por `precisao-temas.json` (D-05, D-15): `exibir` só é verdadeiro se o item é
// `concordam` E a medição existe, está bem formada, foi feita sobre ESTE `temas.json` (sha256), tem `aprovado: true` e o limiar de
// 85% fixado. Sem isso o Tema nasce `exibir = false` e só aparece na fila do Admin. Discordância vai SEMPRE escondida.
//
// Só rótulos, números e identificadores textuais vão nas mensagens: nunca o valor de um dado (o lema grego fica nos bastidores, D-11).

import { createHash } from "node:crypto";
import type pg from "pg";
import { parse as lerYaml } from "yaml";
import { z } from "zod";
import { ErroContrato } from "../../src/modules/acervo/schemas";
import { origemDaChave } from "../../src/modules/mapa/chaves-de-origem";
import {
  aplicarLote,
  chaveNatural,
  type LinhaDeLigacao,
  type TipoDeLigacao,
} from "./aplicar-ligacao";
import { emLotes, falhar, idDoNo, lerJson, lerTexto, listar, passo } from "./carregar-referencia";
import { type Evangelho, interpretarYaml, type Secao } from "./conferir-robertson";
import { lerDicionario, validarDicionario } from "./dicionario";
import { wilson95 } from "./medir-temas";
import { interpretarNomesYaml } from "./nomes-esquema";
import type { ContextoDeCarga, PassoDeCarga, ResultadoDoPasso } from "./passos";
import { chaveDoCredito, entradaDoConjunto } from "./registro-de-conjuntos";
import { ErroDeReferencia } from "./regras-de-referencia";
import { esquemaTema, semAcentoECaixa } from "./temas-esquema";

const LOTE = 1000;

/** O conjunto de dados a que pertencem os arquivos de `data/mapa-ia/` no lock (plano 03-28): crédito e versão do dado vêm dele. */
export const ORIGEM_DA_IA = "textos-ia-mapa";

/** O limiar de precisão fixado em commit ANTES da medição (D-15). Nenhuma medição com limiar menor libera Tema. */
export const LIMIAR_DE_PRECISAO = 0.85;

const CHAVES = {
  secoes: "mapa-ia/robertson-secoes.yaml",
  vocabulario: "mapa-ia/temas-vocabulario.yaml",
  temas: "mapa-ia/temas.json",
  precisao: "mapa-ia/precisao-temas.json",
  nomes: "mapa-ia/nomes-pt.yaml",
  dicionario: "mapa-ia/dicionario-pt-lema.yaml",
} as const;

const TEMA: "tema-dois-modelos" = "tema-dois-modelos";
const HARMONIA: "robertson-1922" = "robertson-1922";

/** O livro (chave BB) de cada evangelho nas seções de Robertson e a ordem em que os pares são montados. */
const LIVRO_DO_EVANGELHO: Readonly<Record<Evangelho, number>> = { mt: 40, mc: 41, lc: 42, jo: 43 };
const EVANGELHOS: readonly Evangelho[] = ["mt", "mc", "lc", "jo"];

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
const livroDe = (chave: number): number => Math.floor(chave / 1_000_000);

// ───────────────────────── a decisão de visibilidade do Tema (pura) ─────────────────────────

export type Liberacao = { liberado: true } | { liberado: false; motivo: string };

const sha64 = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * O CONTRATO COMPLETO da medição que `medir-temas.ts` grava (revisão cruzada da Fase 3, plano 03-69): um JSON com só
 * `aprovado: true`, a precisão, o limiar e o sha do `temas.json` NÃO libera Tema; a medição traz a amostra, os acertos, o
 * intervalo, o controle do revisor e o sha das seções sobre as quais mediu.
 */
const esquemaPrecisao = z.object({
  aprovado: z.boolean(),
  precisao: z.number().min(0).max(1),
  limiar: z.number().min(0).max(1),
  acertos: z.number().int().min(0),
  amostra_n: z.number().int().min(1),
  wilson95: z.object({ inferior: z.number().min(0).max(1), superior: z.number().min(0).max(1) }),
  criterios_commit: z.string().regex(/^[0-9a-f]{40}$/),
  rodada: z.number().int().min(1).max(2),
  modo: z.enum(["completo", "endurecido"]),
  temas_sha256: sha64,
  secoes_sha256: sha64,
  amostra_sha256: sha64,
  controle_do_revisor: z.object({
    plantados: z.number().int().min(1),
    plantados_reprovados: z.number().int().min(0),
    reais: z.number().int().min(1),
    reais_aprovados: z.number().int().min(0),
  }),
});

/**
 * O que a medição tem de provar para liberar, espelho de `data/mapa-ia/criterios-temas.yaml` (fixado em commit ANTES da medição; um
 * teste confere que o espelho não se afastou do arquivo): amostra de 100, o revisor reprova os 10 plantados e aprova ao menos 35 dos
 * itens reais.
 */
export const EXIGENCIAS_DA_MEDICAO = {
  amostra: 100,
  /** Os totais FIXADOS do controle: 10 itens plantados e 40 reais (50 no total); outro total não é o controle do critério. */
  plantados: 10,
  reais: 40,
  reprovarPlantados: 10,
  aprovarReais: 35,
} as const;

/** O que a carga já leu e a medição precisa conferir: o sha256 do `temas.json` e o das seções de Robertson que estão sendo carregados. */
export type ShasDaCarga = { temas: string; secoes: string };

/**
 * A medição de precisão libera os Temas `concordam`? `texto` é o conteúdo de `precisao-temas.json` (ou `null` se ele não existe)
 * e `shas` traz o sha256 do `temas.json` e o das seções que estão sendo carregados. NADA que não prove a aprovação libera: arquivo
 * ausente, ilegível, fora do contrato completo, `aprovado` falso ou incoerente com a precisão, limiar abaixo de 85%, precisão abaixo
 * do limiar, contas que não fecham (acertos sobre amostra, intervalo de Wilson), controle do revisor que não passou, ou medição de
 * OUTRO `temas.json` ou de OUTRAS seções devolvem `liberado: false` com o motivo (só um rótulo, nunca o conteúdo).
 */
export function liberacaoDosTemas(texto: string | null, shas: ShasDaCarga): Liberacao {
  if (texto === null) return { liberado: false, motivo: "a medição de precisão não existe" };
  let bruto: unknown;
  try {
    bruto = JSON.parse(texto);
  } catch {
    return { liberado: false, motivo: "a medição de precisão está ilegível" };
  }
  const r = esquemaPrecisao.safeParse(bruto);
  if (!r.success) return { liberado: false, motivo: "a medição de precisão está fora do formato" };
  const m = r.data;
  if (!m.aprovado) return { liberado: false, motivo: "a medição de precisão não aprovou" };
  if (m.limiar < LIMIAR_DE_PRECISAO)
    return { liberado: false, motivo: "o limiar da medição está abaixo do fixado (D-15)" };
  if (m.precisao < m.limiar)
    return { liberado: false, motivo: "a precisão medida está abaixo do limiar" };
  if (m.temas_sha256 !== shas.temas)
    return { liberado: false, motivo: "a medição é de outro temas.json que o carregado" };
  if (m.secoes_sha256 !== shas.secoes)
    return {
      liberado: false,
      motivo: "a medição é de outras seções de Robertson que as carregadas",
    };
  const incoerente = (motivo: string): Liberacao => ({
    liberado: false,
    motivo: `a medição de precisão é incoerente: ${motivo}`,
  });
  if (m.acertos > m.amostra_n) return incoerente("mais acertos que itens");
  if (m.amostra_n < EXIGENCIAS_DA_MEDICAO.amostra) return incoerente("amostra menor que a fixada");
  if (Math.abs(m.precisao - m.acertos / m.amostra_n) > 1e-9)
    return incoerente("a precisão não é acertos sobre amostra");
  const w = wilson95(m.acertos, m.amostra_n);
  if (
    Math.abs(w.inferior - m.wilson95.inferior) > 1e-6 ||
    Math.abs(w.superior - m.wilson95.superior) > 1e-6
  )
    return incoerente("o intervalo de Wilson não bate com os acertos");
  const c = m.controle_do_revisor;
  if (c.plantados_reprovados > c.plantados || c.reais_aprovados > c.reais)
    return incoerente("o controle do revisor tem mais aprovados que itens");
  if (c.plantados !== EXIGENCIAS_DA_MEDICAO.plantados || c.reais !== EXIGENCIAS_DA_MEDICAO.reais)
    return { liberado: false, motivo: "o controle do revisor não tem os totais fixados" };
  if (
    c.plantados_reprovados < EXIGENCIAS_DA_MEDICAO.reprovarPlantados ||
    c.reais_aprovados < EXIGENCIAS_DA_MEDICAO.aprovarReais
  )
    return { liberado: false, motivo: "o controle do revisor não passou" };
  return { liberado: true };
}

// ───────────────────────── leitura e conferência dos arquivos ─────────────────────────

/** O arquivo está no lock de IA com a origem do conjunto cujo crédito e versão o passo usa (a classe da rodada 1 do 03-18). */
function conferirOrigemDoArquivo(ctx: ContextoDeCarga, nome: string, arquivo: string): void {
  const entrada = ctx.alvos.ia.lock.derivados[arquivo];
  if (!entrada) falhar(nome, `o arquivo de IA não está no lock: ${arquivo}`);
  else if (entrada.origem_id !== ORIGEM_DA_IA)
    falhar(
      nome,
      `o arquivo de IA está no lock com outra origem que a de ${ORIGEM_DA_IA}: ${arquivo}`,
    );
}

const noLock = (ctx: ContextoDeCarga, arquivo: string): boolean =>
  ctx.alvos.ia.lock.derivados[arquivo] !== undefined;

/** Uma falha de contrato de outro plano (esquema do YAML) vira erro de rótulo desta carga, sem o conteúdo. */
function conferido<T>(nome: string, ler: () => T): T {
  try {
    return ler();
  } catch (erro) {
    if (erro instanceof ErroDeReferencia) throw erro;
    const mensagem = erro instanceof Error ? erro.message : "fora do contrato";
    // As mensagens dos esquemas dos planos 13, 19, 24 e 26 nomeiam campo e regra, nunca o dado; corta o tamanho por segurança.
    return falhar(nome, mensagem.slice(0, 300));
  }
}

function avisar(resultado: ResultadoDoPasso, mensagem: string): void {
  resultado.avisos = [...(resultado.avisos ?? []), mensagem];
}

function somar(resultado: ResultadoDoPasso, c: { inseridos: number; atualizados: number }): void {
  resultado.inseridos += c.inseridos;
  resultado.atualizados += c.atualizados;
}

/**
 * O passo só escreve Ligação se o `datasets.yaml` DESTE build não está atrás do crédito que o banco já guarda: a `versao_do_dado`
 * vem dele, e um build antigo com o mesmo lock a reescreveria para trás (a classe "build antigo reescreve dado novo"). `null`
 * quando o build está atrás (o passo avisa e sai); senão a versão do conjunto.
 */
async function versaoDoCredito(
  tx: pg.Client,
  ctx: ContextoDeCarga,
  nome: string,
): Promise<string | null> {
  const entrada = entradaDoConjunto(ORIGEM_DA_IA, ctx.registro);
  const r = await tx.query<{ geracao: number }>(
    "select geracao from acervo.mapa_carga_registro where conjunto = $1",
    [chaveDoCredito(ORIGEM_DA_IA)],
  );
  const noBanco = r.rows[0]?.geracao;
  if (noBanco === undefined || noBanco < entrada.revisao)
    throw new ErroDeReferencia(
      `${nome}: o crédito de ${ORIGEM_DA_IA} não está registrado nesta carga na revisão do registro de conjuntos`,
    );
  if (noBanco > entrada.revisao) return null;
  return entrada.commit;
}

/**
 * `versao` é a versão do dado que as Ligações levam; `null` quando o build está ATRÁS do crédito do banco: aí o corpo monta as
 * linhas só para decidir o que NÃO tem mais suporte e o passo apenas ESCONDE (nunca insere, nunca atualiza a versão).
 */
type Corpo = (
  tx: pg.Client,
  ctx: ContextoDeCarga,
  resultado: ResultadoDoPasso,
  versao: string | null,
) => Promise<void>;

/** Um passo de Ligações inferidas: a guarda do `pular` (de `passo()`), a da origem dos arquivos e a do crédito atrasado vêm antes. */
function passoDeLigacoes(nome: string, arquivos: readonly string[], corpo: Corpo): PassoDeCarga {
  return passo(nome, async (tx, ctx, resultado) => {
    for (const arquivo of arquivos) conferirOrigemDoArquivo(ctx, nome, arquivo);
    const versao = await versaoDoCredito(tx, ctx, nome);
    if (versao === null)
      avisar(
        resultado,
        `aviso: o passo ${nome} só escondeu o que o dado atual não sustenta: o banco já tem uma revisão do crédito de ${ORIGEM_DA_IA} mais nova que a deste build.`,
      );
    await corpo(tx, ctx, resultado, versao);
  });
}

// ───────────────────────── as seções de Robertson ─────────────────────────

type Intervalo = { inicio: number; fim: number };
type TrechoDaSecao = Intervalo & { evangelho: Evangelho; livro: number };

function lerSecoes(ctx: ContextoDeCarga, nome: string): Secao[] {
  const doc = conferido(nome, () =>
    interpretarYaml(lerTexto(ctx, "ia", CHAVES.secoes), "robertson-secoes.yaml"),
  );
  const ids = doc.secoes.map((s) => s.id);
  if (new Set(ids).size !== ids.length) falhar(nome, "seção repetida no arquivo");
  const ordens = doc.secoes.map((s) => s.ordem);
  if (new Set(ordens).size !== ordens.length) falhar(nome, "ordem repetida no arquivo");
  return doc.secoes;
}

/** Os trechos de uma seção, por evangelho e por início (a ordem em que a Harmonia os cita). Confere o evangelho e o intervalo. */
export function trechosDaSecao(secao: Secao, nome = "pericopes"): TrechoDaSecao[] {
  const trechos: TrechoDaSecao[] = [];
  for (const ev of EVANGELHOS) {
    const livro = LIVRO_DO_EVANGELHO[ev];
    const lista = [...(secao.refs[ev] ?? [])].sort((a, b) => a.inicio - b.inicio || a.fim - b.fim);
    for (const i of lista) {
      if (i.inicio > i.fim || livroDe(i.inicio) !== livro || livroDe(i.fim) !== livro)
        falhar(nome, `seção ${secao.id}: trecho fora do evangelho ${ev} ou invertido`);
      trechos.push({ inicio: i.inicio, fim: i.fim, evangelho: ev, livro });
    }
  }
  const inicios = trechos.map((t) => t.inicio);
  if (new Set(inicios).size !== inicios.length)
    falhar(nome, `seção ${secao.id}: dois trechos com o mesmo início`);
  return trechos;
}

const PASSO_PERICOPES = passo("pericopes", async (tx, ctx, resultado) => {
  const nome = "pericopes";
  const secoes = lerSecoes(ctx, nome);
  somar(
    resultado,
    await emLotes(
      tx,
      secoes,
      `insert into acervo.mapa_pericope (id, ordem, titulo_en, titulo_pt)
       select * from unnest($1::text[], $2::int[], $3::text[], $4::text[])
       on conflict (id) do update set ordem = excluded.ordem, titulo_en = excluded.titulo_en, titulo_pt = excluded.titulo_pt
       where (mapa_pericope.ordem, mapa_pericope.titulo_en, mapa_pericope.titulo_pt)
         is distinct from (excluded.ordem, excluded.titulo_en, excluded.titulo_pt)
       returning (xmax = 0) as inserido`,
      (lote) => [
        lote.map((s) => s.id),
        lote.map((s) => s.ordem),
        lote.map((s) => s.titulo_en),
        lote.map((s) => s.titulo_pt),
      ],
    ),
  );
  const trechos = secoes.flatMap((s) =>
    trechosDaSecao(s, nome).map((t) => ({ ...t, secao: s.id })),
  );
  somar(
    resultado,
    await emLotes(
      tx,
      trechos,
      `insert into acervo.mapa_pericope_trecho (pericope_id, evangelho, inicio, fim)
       select * from unnest($1::text[], $2::smallint[], $3::int[], $4::int[])
       on conflict (pericope_id, inicio) do update set evangelho = excluded.evangelho, fim = excluded.fim
       where (mapa_pericope_trecho.evangelho, mapa_pericope_trecho.fim) is distinct from (excluded.evangelho, excluded.fim)
       returning (xmax = 0) as inserido`,
      (lote) => [
        lote.map((t) => t.secao),
        lote.map((t) => t.livro),
        lote.map((t) => t.inicio),
        lote.map((t) => t.fim),
      ],
    ),
  );
  // Nada é apagado: seção ou trecho que o banco tem e o arquivo atual não traz fica à vista e vira conflito (código 3).
  const idsDoArquivo = new Set(secoes.map((s) => s.id));
  const doBanco = await tx.query<{ id: string }>("select id from acervo.mapa_pericope");
  const sobram = doBanco.rows.filter((l) => !idsDoArquivo.has(l.id)).length;
  if (sobram > 0)
    resultado.conflitos.push(
      `${nome}: ${sobram} seção(ões) no banco que o arquivo atual não traz (nada foi apagado)`,
    );
  const trechosDoArquivo = new Set(trechos.map((t) => `${t.secao}\t${t.inicio}`));
  const trechosDoBanco = await tx.query<{ pericope_id: string; inicio: number }>(
    "select pericope_id, inicio from acervo.mapa_pericope_trecho",
  );
  const trechosQueSobram = trechosDoBanco.rows.filter(
    (l) => !trechosDoArquivo.has(`${l.pericope_id}\t${l.inicio}`),
  ).length;
  if (trechosQueSobram > 0)
    resultado.conflitos.push(
      `${nome}: ${trechosQueSobram} trecho(s) no banco que o arquivo atual não traz (nada foi apagado)`,
    );
});

// ───────────────────────── o vocabulário de Temas ─────────────────────────

/**
 * O vocabulário fechado (plano 03-19). O esquema do plano limita o total a 60 a 100 Temas, regra de AUTORIA conferida pelos testes
 * dele; aqui vale a integridade que a carga precisa (cada Tema bem formado, id e nome únicos), para o fixture mínimo caber.
 */
const esquemaVocabulario = z.strictObject({ temas: z.array(esquemaTema).min(1) });

function lerVocabulario(ctx: ContextoDeCarga, nome: string) {
  const bruto = conferido(nome, () => {
    let dado: unknown;
    try {
      dado = lerYaml(lerTexto(ctx, "ia", CHAVES.vocabulario));
    } catch {
      throw new ErroContrato("temas-vocabulario.yaml: YAML ilegível");
    }
    const r = esquemaVocabulario.safeParse(dado);
    if (!r.success)
      throw new ErroContrato(
        `temas-vocabulario.yaml: ${r.error.issues
          .slice(0, 3)
          .map((i) => `${i.path.join(".") || "raiz"}: ${i.message}`)
          .join("; ")}`,
      );
    return r.data;
  });
  const ids = bruto.temas.map((t) => t.id);
  if (new Set(ids).size !== ids.length) falhar(nome, "id de Tema repetido no vocabulário");
  // Duas grafias do mesmo nome (sem acento e sem caixa) deixariam dois Temas indistinguíveis na tela: a regra do plano 03-19.
  const nomes = bruto.temas.map((t) => semAcentoECaixa(t.nome_pt));
  if (new Set(nomes).size !== nomes.length)
    falhar(nome, "nome de Tema repetido no vocabulário (sem acento e sem caixa)");
  return bruto.temas;
}

const PASSO_TEMAS = passo("temas", async (tx, ctx, resultado) => {
  const nome = "temas";
  const temas = lerVocabulario(ctx, nome);
  somar(
    resultado,
    await emLotes(
      tx,
      temas.map((t, i) => ({ ...t, ordem: i + 1 })),
      `insert into acervo.mapa_tema (id, nome_pt, descricao_pt, grupo, ordem)
       select * from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::int[])
       on conflict (id) do update set nome_pt = excluded.nome_pt, descricao_pt = excluded.descricao_pt, grupo = excluded.grupo,
         ordem = excluded.ordem
       where (mapa_tema.nome_pt, mapa_tema.descricao_pt, mapa_tema.grupo, mapa_tema.ordem)
         is distinct from (excluded.nome_pt, excluded.descricao_pt, excluded.grupo, excluded.ordem)
       returning (xmax = 0) as inserido`,
      (lote) => [
        lote.map((t) => t.id),
        lote.map((t) => t.nome_pt),
        lote.map((t) => t.descricao_pt),
        lote.map((t) => t.grupo),
        lote.map((t) => t.ordem),
      ],
    ),
  );
  const idsDoArquivo = new Set(temas.map((t) => t.id));
  const doBanco = await tx.query<{ id: string }>("select id from acervo.mapa_tema");
  const sobram = doBanco.rows.filter((l) => !idsDoArquivo.has(l.id)).length;
  if (sobram > 0)
    resultado.conflitos.push(
      `${nome}: ${sobram} Tema(s) no banco que o vocabulário atual não traz (nada foi apagado)`,
    );
});

// ───────────────────────── os nomes em português ─────────────────────────

type TipoDeNo = "pessoas" | "lugares" | "eventos";

async function aplicarNomes(
  tx: pg.Client,
  resultado: ResultadoDoPasso,
  nome: string,
  tipo: TipoDeNo,
  entradas: readonly { id: string; nome_pt: string; tem: boolean; tipoSemForma: boolean }[],
): Promise<void> {
  const tabela = { pessoas: "mapa_pessoa", lugares: "mapa_lugar", eventos: "mapa_evento" }[tipo];
  const originais = await tx.query<{ id: string; original: string }>(
    tipo === "eventos"
      ? `select id, titulo_en as original from acervo.${tabela}`
      : `select id, nome_en as original from acervo.${tabela}`,
  );
  const porId = new Map(originais.rows.map((l) => [l.id, l.original]));
  const ids = entradas.map((e) => e.id);
  if (new Set(ids).size !== ids.length) falhar(nome, `${tipo}: id repetido no arquivo`);
  const semNo = ids.filter((id) => !porId.has(id)).sort();
  if (semNo.length > 0) falhar(nome, `${tipo}: entrada sem nó carregado: ${listar(semNo)}`);
  // `sem_forma_consagrada` exige o nome original (a regra do plano 03-26): a Pessoa ou o Lugar nunca fica com um nome inventado.
  const incoerentes = entradas
    .filter((e) => e.tipoSemForma && e.nome_pt !== porId.get(e.id))
    .map((e) => e.id);
  if (incoerentes.length > 0)
    falhar(
      nome,
      `${tipo}: marcado sem forma consagrada mas diferente do original: ${listar(incoerentes)}`,
    );

  for (let i = 0; i < entradas.length; i += LOTE) {
    const lote = entradas.slice(i, i + LOTE);
    const r =
      tipo === "eventos"
        ? await tx.query(
            `update acervo.${tabela} n set titulo_pt = u.nome_pt
               from unnest($1::text[], $2::text[]) as u(id, nome_pt)
              where n.id = u.id and n.titulo_pt is distinct from u.nome_pt`,
            [lote.map((e) => e.id), lote.map((e) => e.nome_pt)],
          )
        : await tx.query(
            `update acervo.${tabela} n set nome_pt = u.nome_pt, tem_forma_consagrada = u.tem
               from unnest($1::text[], $2::text[], $3::boolean[]) as u(id, nome_pt, tem)
              where n.id = u.id and (n.nome_pt, n.tem_forma_consagrada) is distinct from (u.nome_pt, u.tem)`,
            [lote.map((e) => e.id), lote.map((e) => e.nome_pt), lote.map((e) => e.tem)],
          );
    resultado.atualizados += r.rowCount ?? 0;
  }
  const faltam = [...porId.keys()].filter((id) => !new Set(ids).has(id)).length;
  if (faltam > 0)
    avisar(
      resultado,
      `aviso: ${nome}: ${faltam} ${tipo} sem nome em português (mostram o original).`,
    );
}

const PASSO_NOMES = passo("nomes", async (tx, ctx, resultado) => {
  const nome = "nomes";
  const nomes = conferido(nome, () =>
    interpretarNomesYaml(lerTexto(ctx, "ia", CHAVES.nomes), "nomes-pt.yaml"),
  );
  const comForma = (l: typeof nomes.pessoas) =>
    l.map((e) => ({
      id: e.id,
      nome_pt: e.nome_pt,
      tem: !e.sem_forma_consagrada,
      tipoSemForma: e.sem_forma_consagrada,
    }));
  await aplicarNomes(tx, resultado, nome, "pessoas", comForma(nomes.pessoas));
  await aplicarNomes(tx, resultado, nome, "lugares", comForma(nomes.lugares));
  await aplicarNomes(
    tx,
    resultado,
    nome,
    "eventos",
    nomes.eventos.map((e) => ({ id: e.id, nome_pt: e.titulo_pt, tem: true, tipoSemForma: false })),
  );
});

// ───────────────────────── o dicionário palavra-lema ─────────────────────────

const PASSO_DICIONARIO = passo("dicionario", async (tx, ctx, resultado) => {
  const nome = "dicionario";
  const texto = lerTexto(ctx, "ia", CHAVES.dicionario);
  const lemasDoBanco = await tx.query<{ id: string; transliteracao: string }>(
    "select id, transliteracao from acervo.mapa_lema",
  );
  // Todo o contrato do plano 03-24 ANTES de escrever: cobertura mínima, lema existente e em NFC, glosa conflitante, lexema repetido,
  // rótulo, tamanho. As mensagens do validador não carregam texto grego (nomeiam a família e a transliteração).
  const reprovacoes = validarDicionario(texto, {
    lemas: new Set(lemasDoBanco.rows.map((l) => l.id)),
    transliteracao: new Map(lemasDoBanco.rows.map((l) => [l.id, l.transliteracao])),
  });
  if (reprovacoes.length > 0) {
    // Só o motivo e a contagem: a mensagem do validador cita lexema e glosa, que são DADO (rodada 4 do Codex, MÉDIA).
    const porMotivo = new Map<string, number>();
    for (const r of reprovacoes) porMotivo.set(r.motivo, (porMotivo.get(r.motivo) ?? 0) + 1);
    falhar(
      nome,
      `${reprovacoes.length} reprovação(ões): ${[...porMotivo.entries()]
        .slice(0, 5)
        .map(([motivo, n]) => `${motivo} (${n})`)
        .join("; ")}`,
    );
  }
  const dicionario = lerDicionario(texto);

  const linhas = dicionario.familias.flatMap((f) =>
    f.lexemas.flatMap((lexema) =>
      f.lemas.map((l) => ({ familia: f.id, lexema, lema: l.lema, cobertura: f.cobertura })),
    ),
  );
  somar(
    resultado,
    await emLotes(
      tx,
      linhas,
      `insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura)
       select * from unnest($1::text[], $2::text[], $3::text[], $4::numeric[])
       on conflict (familia_id, lexema, lema_id) do update set cobertura = excluded.cobertura
       where mapa_dicionario.cobertura is distinct from excluded.cobertura
       returning (xmax = 0) as inserido`,
      (lote) => [
        lote.map((l) => l.familia),
        lote.map((l) => l.lexema),
        lote.map((l) => l.lema),
        lote.map((l) => l.cobertura),
      ],
    ),
  );

  // A glosa de cada lema (o validador já provou que o mesmo lema não tem duas glosas diferentes entre as famílias).
  const glosas = new Map<string, string>();
  for (const f of dicionario.familias)
    for (const l of f.lemas) if (!glosas.has(l.lema)) glosas.set(l.lema, l.glosa.trim());
  const pares = [...glosas.entries()];
  for (let i = 0; i < pares.length; i += LOTE) {
    const lote = pares.slice(i, i + LOTE);
    const r = await tx.query(
      `update acervo.mapa_lema n set glosa_pt = u.glosa
         from unnest($1::text[], $2::text[]) as u(id, glosa)
        where n.id = u.id and n.glosa_pt is distinct from u.glosa`,
      [lote.map((p) => p[0]), lote.map((p) => p[1])],
    );
    resultado.atualizados += r.rowCount ?? 0;
  }

  // Nada é apagado: a linha do dicionário que o arquivo atual deixou de trazer fica à vista e vira conflito.
  const doArquivo = new Set(linhas.map((l) => `${l.familia}\t${l.lexema}\t${l.lema}`));
  const doBanco = await tx.query<{ familia_id: string; lexema: string; lema_id: string }>(
    "select familia_id, lexema, lema_id from acervo.mapa_dicionario",
  );
  const sobram = doBanco.rows.filter(
    (l) => !doArquivo.has(`${l.familia_id}\t${l.lexema}\t${l.lema_id}`),
  ).length;
  if (sobram > 0)
    resultado.conflitos.push(
      `${nome}: ${sobram} linha(s) no banco que o dicionário atual não traz (nada foi apagado)`,
    );
});

// ───────────────────────── as Ligações inferidas ─────────────────────────

/**
 * Aplica as linhas em lotes de 1.000 pela porta única, soma o resultado e relata o conflito de cada Ligação que a carga recusou
 * tocar (removida ou corrigida pelo Admin). Depois trata as Ligações INFERIDAS do banco, deste tipo e método, que o arquivo ATUAL
 * não traz: nada é apagado e elas viram conflito (código 3), MAS a que ninguém revisou e ainda está à mostra é ESCONDIDA pela mesma
 * porta (`exibir = false`, nada mais muda): o dado atual, e a medição de precisão que vale para ele, não a sustentam mais (rodada 1
 * do Codex, ALTA). A `confirmada` pelo Admin, a `corrigida` e a `removida` ficam como ele as deixou. Se a Ligação voltar ao arquivo
 * numa carga futura, a porta a devolve ao `exibir` que o dado então decidir.
 */
async function aplicar(
  tx: pg.Client,
  resultado: ResultadoDoPasso,
  rotulo: string,
  tipo: TipoDeLigacao,
  metodo: typeof TEMA | typeof HARMONIA,
  linhas: readonly LinhaDeLigacao[],
  apenasEsconder: boolean,
): Promise<void> {
  if (!apenasEsconder)
    for (let i = 0; i < linhas.length; i += LOTE) {
      const r = await aplicarLote(tx, linhas.slice(i, i + LOTE));
      resultado.inseridos += r.inseridos;
      resultado.atualizados += r.atualizados;
      for (const id of r.conflitos) resultado.conflitos.push(`ligacao ${id}`);
    }
  const esperadas = new Map(linhas.map((l) => [chaveNatural(l), l]));
  const doBanco = await tx.query<
    LinhaDeLigacao & { chave_natural: string; estado_revisao: string }
  >(
    `select chave_natural, estado_revisao, tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo,
            versao_do_dado, votos, evento_id, exibir
       from acervo.mapa_ligacao where tipo = $1 and conjunto_ou_metodo = $2 and origem = 'inferida'`,
    [tipo, metodo],
  );
  // Só se ESCONDE (nunca se mostra aqui): a `nao_revisada` à mostra que o arquivo atual não traz, ou que traz com `exibir = false`
  // (o segundo caso só acontece no modo `apenasEsconder`: no normal a porta acima já a escondeu). Os campos são os do banco, então
  // a versão do dado e o resto ficam como estão (rodada 2 do Codex, ALTA: o build atrás do crédito também esconde).
  const aEsconder: LinhaDeLigacao[] = doBanco.rows
    .filter(
      (l) =>
        l.estado_revisao === "nao_revisada" &&
        l.exibir &&
        esperadas.get(l.chave_natural)?.exibir !== true,
    )
    .map(({ chave_natural: _chave, estado_revisao: _estado, ...linha }) => ({
      ...linha,
      exibir: false,
    }));
  for (let i = 0; i < aEsconder.length; i += LOTE) {
    const r = await aplicarLote(tx, aEsconder.slice(i, i + LOTE));
    resultado.atualizados += r.atualizados;
    for (const id of r.conflitos) resultado.conflitos.push(`ligacao ${id}`);
  }
  const obsoletas = doBanco.rows.filter((l) => !esperadas.has(l.chave_natural)).length;
  if (obsoletas > 0)
    resultado.conflitos.push(
      `${rotulo}: ${obsoletas} ligação(ões) no banco que o arquivo atual não traz (nada foi apagado)`,
    );
}

/** O id de seção é `rob-NNN` (a posição no Outline): texto livre nunca chega a uma mensagem (rodada 5 do Codex, MÉDIA). */
const idDaSecao = z.string().regex(/^rob-\d{3}$/);

const esquemaTemas = z.object({
  vocabulario_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  modelos: z.array(z.string().min(1)).length(2),
  modo: z.enum(["completo", "endurecido"]),
  itens: z.array(
    z.discriminatedUnion("estado", [
      z.object({ secao: idDaSecao, tema: idDoNo, estado: z.literal("concordam") }),
      z.object({
        secao: idDaSecao,
        tema: idDoNo,
        estado: z.literal("discordam"),
        proposto_por: z.array(z.string().min(1)).min(1),
      }),
    ]),
  ),
});

const PASSO_LIGACOES_TEMAS = passoDeLigacoes(
  "ligacoes-temas",
  [CHAVES.secoes, CHAVES.temas, CHAVES.vocabulario],
  async (tx, ctx, resultado, versao) => {
    const nome = "ligacoes-temas";
    const secoes = new Map(lerSecoes(ctx, nome).map((s) => [s.id, s]));
    const bytesDosTemas = ctx.lerArquivo("ia", CHAVES.temas);
    const temas = lerJson(bytesDosTemas.toString("utf8"), esquemaTemas, nome);
    if (temas.vocabulario_sha256 !== sha256(ctx.lerArquivo("ia", CHAVES.vocabulario)))
      falhar(nome, "temas.json foi montado sobre outro vocabulário que o carregado");

    // A porta de publicação do Tema (D-05, D-15): a medição é lida AQUI, dentro do passo, antes de decidir `exibir`.
    let textoDaMedicao: string | null = null;
    if (noLock(ctx, CHAVES.precisao)) {
      conferirOrigemDoArquivo(ctx, nome, CHAVES.precisao);
      textoDaMedicao = ctx.lerArquivo("ia", CHAVES.precisao).toString("utf8");
    }
    const liberacao = liberacaoDosTemas(textoDaMedicao, {
      temas: sha256(bytesDosTemas),
      secoes: sha256(ctx.lerArquivo("ia", CHAVES.secoes)),
    });
    if (!liberacao.liberado)
      avisar(
        resultado,
        `aviso: ${nome}: nenhum Tema vai ao Estudante (${liberacao.motivo}); todos ficam só na fila do Admin.`,
      );

    const existentes = await tx.query<{ id: string }>("select id from acervo.mapa_tema");
    const idsDeTema = new Set(existentes.rows.map((l) => l.id));
    const foraDoBanco = [
      ...new Set(temas.itens.map((i) => i.tema).filter((t) => !idsDeTema.has(t))),
    ].sort();
    if (foraDoBanco.length > 0) falhar(nome, `Tema fora de mapa_tema: ${listar(foraDoBanco)}`);
    const foraDasSecoes = [
      ...new Set(temas.itens.map((i) => i.secao).filter((s) => !secoes.has(s))),
    ].sort();
    if (foraDasSecoes.length > 0)
      falhar(nome, `seção fora de robertson-secoes: ${listar(foraDasSecoes)}`);
    const vistos = temas.itens.map((i) => `${i.secao}\t${i.tema}`);
    if (new Set(vistos).size !== vistos.length) falhar(nome, "item repetido no temas.json");

    const origem = origemDaChave(TEMA);
    const porChave = new Map<string, LinhaDeLigacao>();
    let repetidas = 0;
    let escondidas = 0;
    for (const item of temas.itens) {
      // `exibir` é o E das duas condições: só o item que os dois modelos propuseram, e só com a medição aprovada.
      const exibir = liberacao.liberado && item.estado === "concordam";
      for (const t of trechosDaSecao(secoes.get(item.secao) as Secao, nome)) {
        const linha: LinhaDeLigacao = {
          tipo: "tema",
          a_inicio: t.inicio,
          a_fim: t.fim,
          b_tipo: "tema",
          b_id: item.tema,
          b_inicio: null,
          b_fim: null,
          origem,
          conjunto_ou_metodo: TEMA,
          versao_do_dado: versao ?? "",
          votos: null,
          evento_id: null,
          exibir,
        };
        // Duas seções com o mesmo intervalo e o mesmo Tema dariam a mesma chave: vale a primeira (ordem do arquivo), sempre a mesma.
        const k = chaveNatural(linha);
        const antes = porChave.get(k);
        if (antes) {
          repetidas++;
          // O mais restritivo: nunca expõe por causa da repetição.
          if (antes.exibir && !exibir) porChave.set(k, linha);
        } else porChave.set(k, linha);
      }
    }
    for (const l of porChave.values()) if (!l.exibir) escondidas++;
    if (repetidas > 0)
      avisar(
        resultado,
        `aviso: ${nome}: ${repetidas} par(es) repetido(s) de intervalo e Tema; vale o que fica escondido.`,
      );
    avisar(
      resultado,
      `aviso: ${nome}: ${porChave.size - escondidas} à mostra, ${escondidas} só na fila do Admin.`,
    );
    await aplicar(tx, resultado, nome, "tema", TEMA, [...porChave.values()], versao === null);
  },
);

/**
 * As Paralelas de uma seção: para cada par ORDENADO de evangelhos distintos, uma por par de trechos (a ponta A é o trecho de um
 * evangelho e a B, o do outro). Seção de um evangelho só não gera nada.
 */
export function paralelasDaSecao(
  trechos: readonly TrechoDaSecao[],
): { a: Intervalo; b: Intervalo }[] {
  const pares: { a: Intervalo; b: Intervalo }[] = [];
  for (const x of trechos)
    for (const y of trechos) {
      if (x.evangelho === y.evangelho) continue;
      pares.push({ a: { inicio: x.inicio, fim: x.fim }, b: { inicio: y.inicio, fim: y.fim } });
    }
  return pares;
}

const PASSO_PARALELAS_ROBERTSON = passoDeLigacoes(
  "ligacoes-paralelas-robertson",
  [CHAVES.secoes],
  async (tx, ctx, resultado, versao) => {
    const nome = "ligacoes-paralelas-robertson";
    const secoes = [...lerSecoes(ctx, nome)].sort((a, b) => a.ordem - b.ordem);
    const origem = origemDaChave(HARMONIA);
    const porChave = new Map<string, LinhaDeLigacao>();
    let repetidas = 0;
    for (const secao of secoes)
      for (const { a, b } of paralelasDaSecao(trechosDaSecao(secao, nome))) {
        const linha: LinhaDeLigacao = {
          tipo: "paralela",
          a_inicio: a.inicio,
          a_fim: a.fim,
          b_tipo: "passagem",
          b_id: null,
          b_inicio: b.inicio,
          b_fim: b.fim,
          origem,
          conjunto_ou_metodo: HARMONIA,
          versao_do_dado: versao ?? "",
          votos: null,
          evento_id: null,
          exibir: true,
        };
        const k = chaveNatural(linha);
        if (porChave.has(k)) repetidas++;
        else porChave.set(k, linha);
      }
    if (repetidas > 0)
      avisar(
        resultado,
        `aviso: ${nome}: ${repetidas} par(es) repetido(s) entre seções; vale o da seção de menor ordem.`,
      );
    await aplicar(
      tx,
      resultado,
      nome,
      "paralela",
      HARMONIA,
      [...porChave.values()],
      versao === null,
    );
  },
);

/** Os passos de dados de IA, na ordem da carga: as seções, os Temas, os nomes, o dicionário e, depois deles, as Ligações. */
export const PASSOS_DE_IA: readonly PassoDeCarga[] = [
  PASSO_PERICOPES,
  PASSO_TEMAS,
  PASSO_NOMES,
  PASSO_DICIONARIO,
  PASSO_LIGACOES_TEMAS,
  PASSO_PARALELAS_ROBERTSON,
];
