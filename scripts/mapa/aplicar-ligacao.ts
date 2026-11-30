// A ÚNICA porta de escrita de Ligação pela carga (plano 03-18, D-06, D-16, D-17; T-03-29, T-03-30). Os planos 18 (extraídas) e 29
// (inferidas) escrevem `acervo.mapa_ligacao` só por aqui, para a regra que protege o trabalho do Admin viver num lugar.
//
// A regra (`decidir`, função PURA):
//   - sem linha no banco: inserir;
//   - `nao_revisada`: atualiza só o que mudou (todos os campos iguais é `nada`);
//   - `confirmada`: atualiza só METADADO (votos, versão do dado, evento), nunca `exibir` nem o estado: o Admin decidiu o que se vê;
//   - `removida` e `corrigida`: INTACTAS, sempre conflito com o id. `corrigir` troca o alvo e deixa a `chave_natural`, então a carga
//     reencontra a linha corrigida pela chave da original e a recusa, em vez de recriar a original ao lado dela.
//
// A decisão é tomada com a linha lida DENTRO da transação da carga, sob `for update` (nunca com um retrato anterior): a lição de
// `carga-nunca-para-tras` do Acervo (02-28). A trava consultiva do carregador já serializa as cargas; o `insert ... on conflict do
// nothing` seguido de nova leitura travada é defesa em profundidade para duas cargas que, por falha de quem as chama, corram juntas.
//
// Nada é apagado e `estado_revisao` e `revisado_em` nunca são escritos aqui (só o `default` da inserção): a extraída nasce e fica
// `nao_revisada` (restrição da 0042), e a inferida só muda de estado pela função do plano 03-06. Só rótulos e ids nas mensagens.

import { createHash } from "node:crypto";
import type pg from "pg";

export type TipoDeLigacao = "paralela" | "referencia_cruzada" | "pessoa" | "lugar" | "tema";
export type TipoDaPontaB = "passagem" | "pessoa" | "lugar" | "tema" | "pericope";
export type EstadoDeRevisao = "nao_revisada" | "confirmada" | "corrigida" | "removida";

/** O que a CARGA calcula para uma Ligação: tudo menos o estado de revisão, que não é da carga. */
export type LinhaDeLigacao = {
  tipo: TipoDeLigacao;
  a_inicio: number;
  a_fim: number;
  b_tipo: TipoDaPontaB;
  b_id: string | null;
  b_inicio: number | null;
  b_fim: number | null;
  origem: "extraida" | "inferida";
  conjunto_ou_metodo: string;
  versao_do_dado: string;
  votos: number | null;
  evento_id: string | null;
  exibir: boolean;
};

export type LigacaoNoBanco = LinhaDeLigacao & { id: string; estado_revisao: EstadoDeRevisao };

export type Decisao =
  | { acao: "inserir" }
  | { acao: "nada" }
  | { acao: "atualizar"; escopo: "completo" | "metadado" }
  | { acao: "conflito"; id: string };

export class ErroDeLigacao extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroDeLigacao";
  }
}

/** Os campos que a carga pode atualizar numa Ligação `nao_revisada`. */
const CAMPOS_COMPLETOS = [
  "b_tipo",
  "b_id",
  "b_inicio",
  "b_fim",
  "origem",
  "conjunto_ou_metodo",
  "versao_do_dado",
  "votos",
  "evento_id",
  "exibir",
] as const satisfies readonly (keyof LinhaDeLigacao)[];

/** Os campos que a carga ainda atualiza depois que o Admin confirmou: metadado, nunca o que ele decidiu (`exibir`, estado). */
const CAMPOS_DE_METADADO = [
  "votos",
  "versao_do_dado",
  "evento_id",
] as const satisfies readonly (keyof LinhaDeLigacao)[];

const mudou = (
  existente: LinhaDeLigacao,
  linha: LinhaDeLigacao,
  campos: readonly (keyof LinhaDeLigacao)[],
): boolean => campos.some((c) => existente[c] !== linha[c]);

/**
 * A regra de decisão. Pura: não toca o que recebe, não lê banco, relógio nem arquivo. `existente` é a linha lida sob trava, na
 * mesma transação em que a decisão será executada.
 */
export function decidir(existente: LigacaoNoBanco | null, linha: LinhaDeLigacao): Decisao {
  if (existente === null) return { acao: "inserir" };
  switch (existente.estado_revisao) {
    case "removida":
    case "corrigida":
      return { acao: "conflito", id: existente.id };
    case "confirmada":
      return mudou(existente, linha, CAMPOS_DE_METADADO)
        ? { acao: "atualizar", escopo: "metadado" }
        : { acao: "nada" };
    case "nao_revisada":
      return mudou(existente, linha, CAMPOS_COMPLETOS)
        ? { acao: "atualizar", escopo: "completo" }
        : { acao: "nada" };
    default:
      // Estado que o banco não deveria ter: nunca cai em `nada` nem em `atualizar`.
      throw new ErroDeLigacao(
        `ligacao ${existente.id}: estado de revisão fora dos quatro conhecidos`,
      );
  }
}

/**
 * A identidade da Ligação para a carga: sha256 de tipo, ponta A, ponta B e conjunto ou método. NUNCA muda com a revisão (o
 * Admin corrige o alvo e a chave fica), nem com votos, versão, evento, `exibir` ou origem. Os campos entram como uma lista JSON
 * (sem ambiguidade de delimitador, nulo diferente de texto vazio).
 */
export function chaveNatural(linha: LinhaDeLigacao): string {
  const campos = [
    linha.tipo,
    linha.a_inicio,
    linha.a_fim,
    linha.b_tipo,
    linha.b_id,
    linha.b_inicio,
    linha.b_fim,
    linha.conjunto_ou_metodo,
  ];
  return createHash("sha256").update(JSON.stringify(campos)).digest("hex");
}

export type ResultadoDoLote = {
  inseridos: number;
  atualizados: number;
  /** Linhas iguais ao que o banco tem (ou confirmadas sem metadado novo): nada foi escrito. */
  iguais: number;
  /** Os ids das Ligações que a carga recusou tocar (removidas ou corrigidas pelo Admin). */
  conflitos: string[];
};

export type ResultadoDaAplicacao = { acao: Decisao["acao"]; id: string };

type LinhaLida = LigacaoNoBanco & { chave_natural: string };

const COLUNAS_LIDAS = `id, chave_natural, tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo,
  versao_do_dado, votos, evento_id, estado_revisao, exibir`;

/** Tentativas de reler depois de uma inserção que outra carga ganhou (a segunda releitura já vê a linha dela). */
const TENTATIVAS = 3;

const colunaDe = <K extends keyof LinhaDeLigacao>(linhas: readonly LinhaDeLigacao[], campo: K) =>
  linhas.map((l) => l[campo]);

/**
 * Aplica um lote de Ligações na transação aberta de `tx` (a carga em lotes de 1.000 linhas: uma ida ao banco por lote e por ação,
 * não por linha). Cada linha passa por `decidir` com a linha lida sob `for update` neste mesmo lote.
 */
export async function aplicarLote(
  tx: pg.Client,
  linhas: readonly LinhaDeLigacao[],
): Promise<ResultadoDoLote> {
  const resultado: ResultadoDoLote = { inseridos: 0, atualizados: 0, iguais: 0, conflitos: [] };
  const chaves = linhas.map(chaveNatural);
  if (new Set(chaves).size !== chaves.length)
    throw new ErroDeLigacao(
      "chave natural repetida no lote (duas linhas da mesma chave oscilariam a cada carga)",
    );
  let pendentes = linhas.map((linha, i) => ({ linha, chave: chaves[i] as string }));
  for (let tentativa = 0; pendentes.length > 0; tentativa++) {
    if (tentativa >= TENTATIVAS)
      throw new ErroDeLigacao(
        `${pendentes.length} ligação(ões) não puderam ser inseridas nem lidas (corrida de cargas)`,
      );
    // A leitura travada. A ordem por chave dá a todas as cargas a mesma ordem de trava (sem ciclo entre elas).
    const lidas = await tx.query<LinhaLida>(
      `select ${COLUNAS_LIDAS} from acervo.mapa_ligacao where chave_natural = any($1::text[]) order by chave_natural for update`,
      [pendentes.map((p) => p.chave)],
    );
    const porChave = new Map(lidas.rows.map((l) => [l.chave_natural, l]));

    const inserir: typeof pendentes = [];
    const completos: { chave: string; linha: LinhaDeLigacao; id: string }[] = [];
    const metadados: typeof completos = [];
    for (const p of pendentes) {
      const existente = porChave.get(p.chave) ?? null;
      if (
        existente &&
        (existente.tipo !== p.linha.tipo ||
          existente.a_inicio !== p.linha.a_inicio ||
          existente.a_fim !== p.linha.a_fim)
      )
        throw new ErroDeLigacao(`ligacao ${existente.id}: a chave natural não confere com a linha`);
      const d = decidir(existente, p.linha);
      if (d.acao === "inserir") inserir.push(p);
      else if (d.acao === "nada") resultado.iguais++;
      else if (d.acao === "conflito") resultado.conflitos.push(d.id);
      else if (d.escopo === "completo")
        completos.push({ chave: p.chave, linha: p.linha, id: (existente as LinhaLida).id });
      else metadados.push({ chave: p.chave, linha: p.linha, id: (existente as LinhaLida).id });
    }

    if (completos.length > 0) {
      const ls = completos.map((c) => c.linha);
      const r = await tx.query(
        `update acervo.mapa_ligacao m
            set b_tipo = u.b_tipo, b_id = u.b_id, b_inicio = u.b_inicio, b_fim = u.b_fim, origem = u.origem,
                conjunto_ou_metodo = u.conjunto_ou_metodo, versao_do_dado = u.versao_do_dado, votos = u.votos,
                evento_id = u.evento_id, exibir = u.exibir
           from unnest($1::text[], $2::text[], $3::text[], $4::int[], $5::int[], $6::text[], $7::text[], $8::text[], $9::int[],
                       $10::text[], $11::boolean[])
                as u(chave_natural, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado, votos, evento_id, exibir)
          where m.chave_natural = u.chave_natural and m.estado_revisao = 'nao_revisada'`,
        [
          completos.map((c) => c.chave),
          colunaDe(ls, "b_tipo"),
          colunaDe(ls, "b_id"),
          colunaDe(ls, "b_inicio"),
          colunaDe(ls, "b_fim"),
          colunaDe(ls, "origem"),
          colunaDe(ls, "conjunto_ou_metodo"),
          colunaDe(ls, "versao_do_dado"),
          colunaDe(ls, "votos"),
          colunaDe(ls, "evento_id"),
          colunaDe(ls, "exibir"),
        ],
      );
      if (r.rowCount !== completos.length)
        throw new ErroDeLigacao("ligacao: o estado mudou sob a trava (atualização completa)");
      resultado.atualizados += completos.length;
    }

    if (metadados.length > 0) {
      const ls = metadados.map((c) => c.linha);
      const r = await tx.query(
        `update acervo.mapa_ligacao m
            set votos = u.votos, versao_do_dado = u.versao_do_dado, evento_id = u.evento_id
           from unnest($1::text[], $2::int[], $3::text[], $4::text[]) as u(chave_natural, votos, versao_do_dado, evento_id)
          where m.chave_natural = u.chave_natural and m.estado_revisao = 'confirmada'`,
        [
          metadados.map((c) => c.chave),
          colunaDe(ls, "votos"),
          colunaDe(ls, "versao_do_dado"),
          colunaDe(ls, "evento_id"),
        ],
      );
      if (r.rowCount !== metadados.length)
        throw new ErroDeLigacao("ligacao: o estado mudou sob a trava (atualização de metadado)");
      resultado.atualizados += metadados.length;
    }

    pendentes = [];
    if (inserir.length > 0) {
      const ls = inserir.map((c) => c.linha);
      const r = await tx.query<{ chave_natural: string }>(
        `insert into acervo.mapa_ligacao
           (tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo, versao_do_dado, votos, evento_id, exibir, chave_natural)
         select * from unnest($1::text[], $2::int[], $3::int[], $4::text[], $5::text[], $6::int[], $7::int[], $8::text[], $9::text[],
                              $10::text[], $11::int[], $12::text[], $13::boolean[], $14::text[])
         on conflict (chave_natural) do nothing
         returning chave_natural`,
        [
          colunaDe(ls, "tipo"),
          colunaDe(ls, "a_inicio"),
          colunaDe(ls, "a_fim"),
          colunaDe(ls, "b_tipo"),
          colunaDe(ls, "b_id"),
          colunaDe(ls, "b_inicio"),
          colunaDe(ls, "b_fim"),
          colunaDe(ls, "origem"),
          colunaDe(ls, "conjunto_ou_metodo"),
          colunaDe(ls, "versao_do_dado"),
          colunaDe(ls, "votos"),
          colunaDe(ls, "evento_id"),
          colunaDe(ls, "exibir"),
          inserir.map((c) => c.chave),
        ],
      );
      resultado.inseridos += r.rowCount ?? 0;
      // A que outra carga inseriu antes volta a ser lida (agora existe) e decidida de novo.
      const entraram = new Set(r.rows.map((l) => l.chave_natural));
      pendentes = inserir.filter((p) => !entraram.has(p.chave));
    }
  }
  return resultado;
}

/** Uma Ligação, pela mesma porta do lote. Devolve o que foi decidido e o id da linha. */
export async function aplicarLigacao(
  tx: pg.Client,
  linha: LinhaDeLigacao,
): Promise<ResultadoDaAplicacao> {
  const r = await aplicarLote(tx, [linha]);
  const chave = chaveNatural(linha);
  const lida = await tx.query<{ id: string }>(
    "select id from acervo.mapa_ligacao where chave_natural = $1",
    [chave],
  );
  const id = (lida.rows[0] as { id: string }).id;
  const acao: Decisao["acao"] =
    r.inseridos > 0
      ? "inserir"
      : r.atualizados > 0
        ? "atualizar"
        : r.conflitos.length > 0
          ? "conflito"
          : "nada";
  return { acao, id };
}
