// Registro dos conjuntos de dados do Mapa (FUND-03, D-07): lê as entradas de `data/datasets.yaml`, confere que cada
// `origem_id` dos dois locks tem crédito completo ANTES de qualquer conexão, e grava cada conjunto em
// `acervo.conjunto_dados`. Só `node:fs`, `node:crypto`, `yaml` e `zod`: nenhuma rede.
//
// Mensagens são só rótulos (o id do conjunto e o nome do campo), nunca o conteúdo do registro.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type pg from "pg";
import { parse } from "yaml";
import { z } from "zod";
import type { EntradaLock } from "./lock";

export class ErroCredito extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroCredito";
  }
}

const texto = z.string().trim().min(1);

/** O que a página de créditos (ACER-12) e a tabela `acervo.conjunto_dados` exigem de um conjunto. */
const esquemaEntrada = z.object({
  nome: texto,
  autores: z.array(texto).min(1),
  licenca: texto,
  url_licenca: texto,
  fonte: texto,
  commit: texto,
  data_versao: texto,
  alteracoes: texto,
  credito_literal: texto.optional(),
});

export type EntradaDeConjunto = z.infer<typeof esquemaEntrada>;

/** Licença que exige o crédito literal da origem (CC BY e derivadas): sem a frase, a atribuição sairia cortada. */
const EXIGE_CREDITO_LITERAL = /^CC BY/;

export type RegistroDeConjuntos = ReadonlyMap<string, unknown>;

/** Lê o YAML inteiro como mapa id → entrada bruta; a validação é por id pedido (`conferirCreditos`). */
export function lerRegistroDeConjuntos(caminho: string): RegistroDeConjuntos {
  let bruto: unknown;
  try {
    bruto = parse(readFileSync(caminho, "utf8"));
  } catch {
    throw new ErroCredito(`registro de conjuntos ausente ou ilegível: ${path.basename(caminho)}`);
  }
  if (bruto === null || typeof bruto !== "object" || Array.isArray(bruto))
    throw new ErroCredito(`registro de conjuntos fora do formato: ${path.basename(caminho)}`);
  return new Map(Object.entries(bruto as Record<string, unknown>));
}

/** Valida UMA entrada: devolve-a tipada ou lança com o id e o nome do campo que falta. */
export function entradaDoConjunto(id: string, registro: RegistroDeConjuntos): EntradaDeConjunto {
  const bruto = registro.get(id);
  if (bruto === undefined || bruto === null) throw new ErroCredito(`credito ausente: ${id}`);
  const r = esquemaEntrada.safeParse(bruto);
  if (!r.success) {
    const campo = r.error.issues[0]?.path.map(String).join(".") || "(entrada)";
    throw new ErroCredito(`credito incompleto: ${id} (${campo})`);
  }
  if (EXIGE_CREDITO_LITERAL.test(r.data.licenca) && !r.data.credito_literal)
    throw new ErroCredito(`credito incompleto: ${id} (credito_literal)`);
  return r.data;
}

/** Cada id tem crédito completo. Reprova no primeiro, na ordem alfabética (determinístico). */
export function conferirCreditos(ids: Iterable<string>, registro: RegistroDeConjuntos): void {
  for (const id of [...new Set(ids)].sort()) entradaDoConjunto(id, registro);
}

/** Os `origem_id` distintos das entradas de um lock. */
export function origensDoLock(derivados: Readonly<Record<string, EntradaLock>>): Set<string> {
  return new Set(Object.values(derivados).map((e) => e.origem_id));
}

/**
 * O selo de UM conjunto: sha256 das linhas `chave<TAB>sha256` dos arquivos do lock que ele produziu, em ordem. Só muda
 * quando muda um arquivo DELE (a geração do lock sobe com qualquer arquivo, então ela não serve de selo por conjunto).
 */
export function seloDoConjunto(
  id: string,
  derivados: Readonly<Record<string, EntradaLock>>,
): string {
  const linhas = Object.entries(derivados)
    .filter(([, e]) => e.origem_id === id)
    .map(([chave, e]) => `${chave}\t${e.sha256}\n`)
    .sort();
  return createHash("sha256").update(linhas.join("")).digest("hex");
}

export type ResultadoDoConjunto = "inserido" | "atualizado" | "igual";

/**
 * Grava um conjunto em `acervo.conjunto_dados`: insere, ou atualiza só se algum campo mudou. `edicao_exibida` fica nulo
 * (é da Bíblia). Nunca apaga. Roda dentro da transação da carga, sob a trava.
 */
export async function gravarConjunto(
  tx: pg.Client,
  id: string,
  e: EntradaDeConjunto,
  sha256Lock: string,
): Promise<ResultadoDoConjunto> {
  const r = await tx.query<{ inserido: boolean }>(
    `insert into acervo.conjunto_dados (id, nome, versao, commit, licenca, url_licenca, sha256_lock, edicao_exibida)
     values ($1, $2, $3, $4, $5, $6, $7, null)
     on conflict (id) do update set nome = excluded.nome, versao = excluded.versao, commit = excluded.commit,
       licenca = excluded.licenca, url_licenca = excluded.url_licenca, sha256_lock = excluded.sha256_lock,
       edicao_exibida = excluded.edicao_exibida
     where (conjunto_dados.nome, conjunto_dados.versao, conjunto_dados.commit, conjunto_dados.licenca,
            conjunto_dados.url_licenca, conjunto_dados.sha256_lock, conjunto_dados.edicao_exibida)
       is distinct from (excluded.nome, excluded.versao, excluded.commit, excluded.licenca,
            excluded.url_licenca, excluded.sha256_lock, excluded.edicao_exibida)
     returning (xmax = 0) as inserido`,
    [id, e.nome, e.data_versao, e.commit, e.licenca, e.url_licenca, sha256Lock],
  );
  const linha = r.rows[0];
  if (!linha) return "igual";
  return linha.inserido ? "inserido" : "atualizado";
}
