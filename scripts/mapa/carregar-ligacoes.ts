// Passos da carga das LIGAÇÕES EXTRAÍDAS do Mapa (plano 03-18, D-06, D-09, D-16, D-17, D-34; MAPA-04, MAPA-05, MAPA-09): o
// OpenBible como referência cruzada, e o Theographic como Pessoa, Lugar e Paralela por evento. Entram em `PASSOS_DE_CARGA`
// (passos.ts) depois dos passos de referência (que carregam Pessoas, Lugares e eventos que estas Ligações citam) e rodam na MESMA
// transação do esqueleto (carregar.ts, plano 03-16).
//
// Contrato herdado do 03-16 e do 03-17, valendo para cada passo daqui:
//   - `passo()` (carregar-referencia.ts): com QUALQUER alvo `pular` o corpo nem é chamado (zero arquivo, zero consulta);
//   - arquivo só por `ctx.lerArquivo` (reconfere sha256 e tamanho contra o lock). A única leitura fora dele é o corte do OpenBible
//     (`data/mapa-origens/openbible-referencias.yaml`, que o lock não versiona): ela só pode REPROVAR a carga;
//   - nenhuma rede; nada é apagado: toda escrita passa por `aplicarLote` (aplicar-ligacao.ts), a única porta, que NUNCA toca uma
//     Ligação removida ou corrigida pelo Admin (conflito, código 3) e nunca escreve estado de revisão (a extraída nasce e fica
//     `nao_revisada`, restrição da 0042);
//   - um build cujo `datasets.yaml` está atrás da revisão do crédito que o banco já guarda não escreve (a `versao_do_dado` viria de
//     um registro mais antigo): o passo avisa e não toca nada.
//
// Só rótulos, números e chaves de versículo vão nas mensagens: nunca o valor de um dado.

import type pg from "pg";
import { z } from "zod";
import {
  type ChaveDeOrigem,
  type OrigemDeLigacao,
  origemDaChave,
} from "../../src/modules/mapa/chaves-de-origem";
import {
  aplicarLote,
  chaveNatural,
  type LinhaDeLigacao,
  type TipoDeLigacao,
} from "./aplicar-ligacao";
import {
  falhar,
  idDoNo,
  lerJson,
  lerTexto,
  lerTsv,
  listar,
  passo,
  semRepeticao,
  versiculoInteiro,
} from "./carregar-referencia";
import { lerOrigem, PASTA_ORIGENS } from "./origens";
import type { ContextoDeCarga, PassoDeCarga, ResultadoDoPasso } from "./passos";
import { chaveDoCredito, entradaDoConjunto } from "./registro-de-conjuntos";
import { ErroDeReferencia } from "./regras-de-referencia";

const LOTE = 1000;
/** O teto de intervalos por evangelho e evento para a Paralela (o entorno de 40 nós não comporta o produto cartesiano). */
export const TETO_DE_INTERVALOS_POR_EVANGELHO = 6;

const CHAVES = {
  openbible: "mapa-derivados/openbible-referencias.tsv",
  pessoas: "mapa-derivados/theographic/versiculo-pessoa.tsv",
  lugares: "mapa-derivados/theographic/versiculo-lugar.tsv",
  paralelas: "mapa-derivados/theographic/paralelas-eventos.json",
} as const;

const OPENBIBLE: ChaveDeOrigem = "openbible-referencias";
const THEOGRAPHIC: ChaveDeOrigem = "theographic";

const ehEvangelho = (chave: number): boolean => chave >= 40_000_000 && chave <= 43_999_999;
const livroDe = (chave: number): number => Math.floor(chave / 1_000_000);

// ───────────────────────── o banco ─────────────────────────

/**
 * O passo só escreve se o `datasets.yaml` DESTE build não está atrás do crédito que o banco já guarda: a `versao_do_dado` das
 * Ligações vem dele, e um build antigo com o mesmo lock a reescreveria para trás (a classe "build antigo reescreve dado novo").
 * `null` quando o build está atrás (o passo avisa e sai); senão a versão do conjunto (commit ou data).
 */
async function versaoDoConjunto(
  tx: pg.Client,
  ctx: ContextoDeCarga,
  conjunto: ChaveDeOrigem,
  nome: string,
): Promise<string | null> {
  const entrada = entradaDoConjunto(conjunto, ctx.registro);
  const r = await tx.query<{ geracao: number }>(
    "select geracao from acervo.mapa_carga_registro where conjunto = $1",
    [chaveDoCredito(conjunto)],
  );
  const noBanco = r.rows[0]?.geracao;
  // O passo `conjuntos` (mesma transação, antes deste) registra a revisão de todo conjunto que o lock cita. Sem registro, ou com
  // uma revisão MENOR que a do arquivo, o conjunto não foi registrado por esta carga e a versão não tem de onde vir.
  if (noBanco === undefined || noBanco < entrada.revisao)
    throw new ErroDeReferencia(
      `${nome}: o crédito de ${conjunto} não está registrado nesta carga na revisão do registro de conjuntos`,
    );
  if (noBanco > entrada.revisao) return null;
  return entrada.commit;
}

async function idsDe(tx: pg.Client, tabela: "mapa_pessoa" | "mapa_lugar" | "mapa_evento") {
  const r = await tx.query<{ id: string }>(`select id from acervo.${tabela}`);
  return new Set(r.rows.map((l) => l.id));
}

/**
 * Aplica as linhas em lotes de 1.000 pela porta única, soma o resultado e relata o conflito de cada Ligação que a carga recusou
 * tocar. Depois conta as Ligações do banco, deste tipo e conjunto, que o derivado ATUAL não traz: nada é apagado, então elas
 * ficariam à mostra ao lado das corretas sem ninguém ver; viram conflito (código 3), como as relações obsoletas do 03-17.
 */
async function aplicar(
  tx: pg.Client,
  resultado: ResultadoDoPasso,
  rotulo: string,
  tipo: TipoDeLigacao,
  conjunto: ChaveDeOrigem,
  linhas: readonly LinhaDeLigacao[],
): Promise<void> {
  for (let i = 0; i < linhas.length; i += LOTE) {
    const r = await aplicarLote(tx, linhas.slice(i, i + LOTE));
    resultado.inseridos += r.inseridos;
    resultado.atualizados += r.atualizados;
    for (const id of r.conflitos) resultado.conflitos.push(`ligacao ${id}`);
  }
  const esperadas = new Set(linhas.map(chaveNatural));
  const doBanco = await tx.query<{ chave_natural: string }>(
    "select chave_natural from acervo.mapa_ligacao where tipo = $1 and conjunto_ou_metodo = $2 and origem = 'extraida'",
    [tipo, conjunto],
  );
  const obsoletas = doBanco.rows.filter((l) => !esperadas.has(l.chave_natural)).length;
  if (obsoletas > 0)
    resultado.conflitos.push(
      `${rotulo}: ${obsoletas} ligação(ões) no banco que o derivado atual não traz (nada foi apagado)`,
    );
}

function avisar(resultado: ResultadoDoPasso, mensagem: string): void {
  resultado.avisos = [...(resultado.avisos ?? []), mensagem];
}

/**
 * O arquivo que o passo consome tem de estar no lock com a `origem_id` do conjunto cujo crédito e versão o passo usa: um arquivo
 * do OpenBible atribuído ao Theographic (ou o contrário) faria `conjuntos` não registrar o crédito do conjunto certo, e a versão
 * do dado viria de um registro que a carga não conferiu.
 */
function conferirOrigemDoArquivo(
  ctx: ContextoDeCarga,
  nome: string,
  arquivo: string,
  conjunto: ChaveDeOrigem,
): void {
  const entrada = ctx.alvos.derivados.lock.derivados[arquivo];
  if (!entrada) falhar(nome, "o derivado não está no lock");
  else if (entrada.origem_id !== conjunto)
    falhar(nome, `o derivado está no lock com outra origem que a de ${conjunto}`);
}

/** Um passo de Ligações de um conjunto: a guarda do `pular` (de `passo()`) e a do crédito atrasado vêm antes do corpo. */
function passoDeLigacoes(
  nome: string,
  conjunto: ChaveDeOrigem,
  arquivos: readonly string[],
  corpo: (
    tx: pg.Client,
    ctx: ContextoDeCarga,
    resultado: ResultadoDoPasso,
    versao: string,
  ) => Promise<void>,
): PassoDeCarga {
  return passo(nome, async (tx, ctx, resultado) => {
    for (const arquivo of arquivos) conferirOrigemDoArquivo(ctx, nome, arquivo, conjunto);
    const versao = await versaoDoConjunto(tx, ctx, conjunto, nome);
    if (versao === null) {
      avisar(
        resultado,
        `aviso: o passo ${nome} não tocou nada: o banco já tem uma revisão do crédito de ${conjunto} mais nova que a deste build.`,
      );
      return;
    }
    await corpo(tx, ctx, resultado, versao);
  });
}

const extraida = (origem: OrigemDeLigacao, conjunto: ChaveDeOrigem): void => {
  if (origem !== "extraida")
    throw new Error(`a chave de origem ${conjunto} não é de Ligação extraída`);
};

// ───────────────────────── OpenBible ─────────────────────────

const CABECALHO_OPENBIBLE = "a_inicio\ta_fim\tb_inicio\tb_fim\tvotos";
const chaveDeVersiculoQualquer = versiculoInteiro;

type ParOpenBible = {
  a_inicio: number;
  a_fim: number;
  b_inicio: number;
  b_fim: number;
  votos: number;
};

function lerOpenBible(texto: string, corte: { voto_minimo: number; max_por_passagem: number }) {
  const rotulo = "ligacoes-openbible";
  const linhas = texto.length === 0 ? [] : texto.split("\n");
  if (linhas[0] !== CABECALHO_OPENBIBLE) falhar(rotulo, "cabeçalho do derivado inesperado");
  const corpo = lerTsv(`${linhas.slice(1).join("\n")}`, rotulo, 5);
  const porChave = new Map<string, ParOpenBible>();
  const porA = new Map<string, number>();
  let repetidos = 0;
  corpo.forEach((campos, i) => {
    const n = i + 2;
    const numeros = campos.map((c) => (/^\d{1,8}$/.test(c) ? Number(c) : Number.NaN));
    if (numeros.some(Number.isNaN)) falhar(rotulo, `linha ${n}: campo não numérico`);
    const [a_inicio, a_fim, b_inicio, b_fim, votos] = numeros as [
      number,
      number,
      number,
      number,
      number,
    ];
    if (
      !chaveDeVersiculoQualquer.safeParse(a_inicio).success ||
      !chaveDeVersiculoQualquer.safeParse(a_fim).success
    )
      falhar(rotulo, `linha ${n}: ponta A fora das chaves de versículo`);
    if (
      !chaveDeVersiculoQualquer.safeParse(b_inicio).success ||
      !chaveDeVersiculoQualquer.safeParse(b_fim).success
    )
      falhar(rotulo, `linha ${n}: ponta B fora das chaves de versículo`);
    if (a_inicio > a_fim || b_inicio > b_fim) falhar(rotulo, `linha ${n}: intervalo invertido`);
    if (!ehEvangelho(a_inicio) || !ehEvangelho(a_fim))
      falhar(rotulo, `linha ${n}: a ponta A não está nos evangelhos`);
    if (votos < corte.voto_minimo) falhar(rotulo, `linha ${n}: votos abaixo do corte do registro`);
    const idA = `${a_inicio}-${a_fim}`;
    porA.set(idA, (porA.get(idA) ?? 0) + 1);
    // O derivado pode trazer o mesmo par duas vezes (duas pontas nos evangelhos, uma linha de cada lado): vale o de mais votos.
    const k = `${a_inicio}\t${a_fim}\t${b_inicio}\t${b_fim}`;
    const antes = porChave.get(k);
    if (antes) {
      repetidos++;
      if (votos > antes.votos) porChave.set(k, { a_inicio, a_fim, b_inicio, b_fim, votos });
    } else porChave.set(k, { a_inicio, a_fim, b_inicio, b_fim, votos });
  });
  // A defesa do plano: o derivador já corta por Passagem; mais que o corte do registro é derivado fora do contrato.
  const acima = [...porA.entries()].filter(([, n]) => n > corte.max_por_passagem).map(([a]) => a);
  if (acima.length > 0)
    falhar(
      rotulo,
      `${acima.length} Passagem(ns) com mais de ${corte.max_por_passagem} referências: ${listar(acima)}`,
    );
  return { pares: [...porChave.values()], repetidos };
}

export function passoOpenBible(pastaOrigens: string = PASTA_ORIGENS): PassoDeCarga {
  return passoDeLigacoes(
    "ligacoes-openbible",
    OPENBIBLE,
    [CHAVES.openbible],
    async (tx, ctx, resultado, versao) => {
      const corte = lerOrigem(OPENBIBLE, pastaOrigens).corte;
      if (!corte) falhar("ligacoes-openbible", "o registro da origem não traz o corte");
      const { pares, repetidos } = lerOpenBible(
        lerTexto(ctx, "derivados", CHAVES.openbible),
        corte as { voto_minimo: number; max_por_passagem: number },
      );
      if (repetidos > 0)
        avisar(
          resultado,
          `aviso: ligacoes-openbible: ${repetidos} par(es) repetido(s) no derivado (as duas pontas nos evangelhos); vale o de mais votos.`,
        );
      const origem = origemDaChave(OPENBIBLE);
      extraida(origem, OPENBIBLE);
      const linhas: LinhaDeLigacao[] = pares.map((p) => ({
        tipo: "referencia_cruzada",
        a_inicio: p.a_inicio,
        a_fim: p.a_fim,
        b_tipo: "passagem",
        b_id: null,
        b_inicio: p.b_inicio,
        b_fim: p.b_fim,
        origem,
        conjunto_ou_metodo: OPENBIBLE,
        versao_do_dado: versao,
        votos: p.votos,
        evento_id: null,
        exibir: true,
      }));
      await aplicar(tx, resultado, "ligacoes-openbible", "referencia_cruzada", OPENBIBLE, linhas);
    },
  );
}

// ───────────────────────── Theographic: Pessoa e Lugar ─────────────────────────

function lerVersiculoNo(
  texto: string,
  rotulo: string,
  cabecalho: string,
): { versiculo: number; no: string }[] {
  const linhas = texto.length === 0 ? [] : texto.split("\n");
  if (linhas[0] !== cabecalho) falhar(rotulo, "cabeçalho do derivado inesperado");
  const corpo = lerTsv(linhas.slice(1).join("\n"), rotulo, 2);
  return corpo.map((campos, i) => {
    const versiculo = /^\d{8}$/.test(campos[0] as string) ? Number(campos[0]) : Number.NaN;
    if (!ehEvangelho(versiculo))
      falhar(rotulo, `linha ${i + 2}: chave de versículo fora dos evangelhos`);
    if (!idDoNo.safeParse(campos[1]).success)
      falhar(rotulo, `linha ${i + 2}: identificador de nó inválido`);
    return { versiculo, no: campos[1] as string };
  });
}

function passoDeNo(
  nome: string,
  tipo: "pessoa" | "lugar",
  arquivo: string,
  cabecalho: string,
  tabela: "mapa_pessoa" | "mapa_lugar",
): PassoDeCarga {
  return passoDeLigacoes(nome, THEOGRAPHIC, [arquivo], async (tx, ctx, resultado, versao) => {
    const pares = lerVersiculoNo(lerTexto(ctx, "derivados", arquivo), nome, cabecalho);
    const unicos = [...new Map(pares.map((p) => [`${p.versiculo}\t${p.no}`, p])).values()];
    if (unicos.length !== pares.length)
      avisar(
        resultado,
        `aviso: ${nome}: ${pares.length - unicos.length} par(es) repetido(s) no derivado.`,
      );
    const existentes = await idsDe(tx, tabela);
    const fora = [...new Set(unicos.map((p) => p.no).filter((id) => !existentes.has(id)))].sort();
    if (fora.length > 0) falhar(nome, `nó fora de ${tabela}: ${listar(fora)}`);
    const origem = origemDaChave(THEOGRAPHIC);
    extraida(origem, THEOGRAPHIC);
    const linhas: LinhaDeLigacao[] = unicos.map((p) => ({
      tipo,
      a_inicio: p.versiculo,
      a_fim: p.versiculo,
      b_tipo: tipo,
      b_id: p.no,
      b_inicio: null,
      b_fim: null,
      origem,
      conjunto_ou_metodo: THEOGRAPHIC,
      versao_do_dado: versao,
      votos: null,
      evento_id: null,
      exibir: true,
    }));
    await aplicar(tx, resultado, nome, tipo, THEOGRAPHIC, linhas);
  });
}

// ───────────────────────── Theographic: Paralela por evento ─────────────────────────

const esquemaParalelas = z.array(
  z.strictObject({
    id: idDoNo,
    intervalos: z.array(
      z.strictObject({
        livro: z.number().int().min(40).max(43),
        inicio: versiculoInteiro,
        fim: versiculoInteiro,
      }),
    ),
  }),
);

type Intervalo = { inicio: number; fim: number };

/**
 * As Ligações Paralelas de um evento: para cada par ORDENADO de evangelhos distintos, uma por par de intervalos, com no máximo
 * `TETO_DE_INTERVALOS_POR_EVANGELHO` intervalos por evangelho e evento (os primeiros, por início). O excedente é contado.
 */
export function paralelasDoEvento(intervalos: readonly (Intervalo & { livro: number })[]): {
  pares: { a: Intervalo; b: Intervalo }[];
  excedente: number;
} {
  const porLivro = new Map<number, Intervalo[]>();
  for (const i of intervalos) {
    const lista = porLivro.get(i.livro) ?? [];
    lista.push({ inicio: i.inicio, fim: i.fim });
    porLivro.set(i.livro, lista);
  }
  let excedente = 0;
  for (const [livro, lista] of porLivro) {
    lista.sort((x, y) => x.inicio - y.inicio || x.fim - y.fim);
    if (lista.length > TETO_DE_INTERVALOS_POR_EVANGELHO) {
      excedente += lista.length - TETO_DE_INTERVALOS_POR_EVANGELHO;
      porLivro.set(livro, lista.slice(0, TETO_DE_INTERVALOS_POR_EVANGELHO));
    }
  }
  const livros = [...porLivro.keys()].sort((x, y) => x - y);
  const pares: { a: Intervalo; b: Intervalo }[] = [];
  for (const la of livros)
    for (const lb of livros) {
      if (la === lb) continue;
      for (const a of porLivro.get(la) as Intervalo[])
        for (const b of porLivro.get(lb) as Intervalo[]) pares.push({ a, b });
    }
  return { pares, excedente };
}

const PASSO_PARALELAS = passoDeLigacoes(
  "ligacoes-paralelas-evento",
  THEOGRAPHIC,
  [CHAVES.paralelas],
  async (tx, ctx, resultado, versao) => {
    const nome = "ligacoes-paralelas-evento";
    const eventos = lerJson(lerTexto(ctx, "derivados", CHAVES.paralelas), esquemaParalelas, nome);
    semRepeticao(
      eventos.map((e) => e.id),
      nome,
    );
    for (const e of eventos)
      for (const i of e.intervalos)
        if (i.inicio > i.fim || livroDe(i.inicio) !== i.livro || livroDe(i.fim) !== i.livro)
          falhar(nome, `evento ${e.id}: intervalo fora do evangelho ou invertido`);
    const existentes = await idsDe(tx, "mapa_evento");
    const fora = eventos.map((e) => e.id).filter((id) => !existentes.has(id));
    if (fora.length > 0) falhar(nome, `evento fora de mapa_evento: ${listar(fora)}`);

    const origem = origemDaChave(THEOGRAPHIC);
    extraida(origem, THEOGRAPHIC);
    const ordenados = [...eventos].sort(
      (x, y) => Number(x.id) - Number(y.id) || x.id.localeCompare(y.id),
    );
    const porChave = new Map<string, LinhaDeLigacao>();
    let excedente = 0;
    let repetidas = 0;
    for (const e of ordenados) {
      const r = paralelasDoEvento(e.intervalos);
      excedente += r.excedente;
      for (const { a, b } of r.pares) {
        const linha: LinhaDeLigacao = {
          tipo: "paralela",
          a_inicio: a.inicio,
          a_fim: a.fim,
          b_tipo: "passagem",
          b_id: null,
          b_inicio: b.inicio,
          b_fim: b.fim,
          origem,
          conjunto_ou_metodo: THEOGRAPHIC,
          versao_do_dado: versao,
          votos: null,
          evento_id: e.id,
          exibir: true,
        };
        // Dois eventos podem trazer o mesmo par de intervalos: vale o primeiro (menor id), sempre o mesmo, para a carga não oscilar.
        const k = chaveNatural(linha);
        if (porChave.has(k)) repetidas++;
        else porChave.set(k, linha);
      }
    }
    if (excedente > 0)
      avisar(
        resultado,
        `aviso: ${nome}: ${excedente} intervalo(s) acima do teto de ${TETO_DE_INTERVALOS_POR_EVANGELHO} por evangelho e evento ficaram de fora.`,
      );
    if (repetidas > 0)
      avisar(
        resultado,
        `aviso: ${nome}: ${repetidas} par(es) de intervalos repetido(s) entre eventos; vale o do evento de menor id.`,
      );
    await aplicar(tx, resultado, nome, "paralela", THEOGRAPHIC, [...porChave.values()]);
  },
);

/**
 * Os quatro passos das Ligações extraídas, na ordem da carga. `pastaOrigens` é só do registro do OpenBible (o corte): o
 * padrão é o versionado; o teste aponta para uma pasta de fixture.
 */
export function criarPassosDeLigacoes(
  opcoes: { pastaOrigens?: string } = {},
): readonly PassoDeCarga[] {
  return [
    passoOpenBible(opcoes.pastaOrigens ?? PASTA_ORIGENS),
    passoDeNo(
      "ligacoes-pessoa",
      "pessoa",
      CHAVES.pessoas,
      "versiculo_id\tpessoa_id",
      "mapa_pessoa",
    ),
    passoDeNo("ligacoes-lugar", "lugar", CHAVES.lugares, "versiculo_id\tlugar_id", "mapa_lugar"),
    PASSO_PARALELAS,
  ];
}

export const PASSOS_DE_LIGACOES: readonly PassoDeCarga[] = criarPassosDeLigacoes();
