// pnpm ingest:verify — baixa os 132 arquivos no commit fixado, confere o sha256 de cada um contra o lock
// ANTES de interpretar, interpreta e valida as duas edições. Exit 1 em qualquer divergência.
// Depois confere, OFFLINE, os conjuntos do Mapa (plano 03-15): cada `data/mapa-origens/<id>.yaml` tem entrada em
// `datasets.yaml` com a licença lida na origem e os sha256 dos brutos no lock (`conjuntos`); o bruto em
// `data/raw/mapa/<id>/` é conferido quando existe e declarado NÃO CONFERIDO quando falta (nunca lido como limpo).
// --atualizar-lock grava o lock da Bíblia (uso único; depois o lock é a lei) e preserva `conjuntos`.
// --fixar-conjuntos grava só `conjuntos`, a partir dos registros de origem (sem rede). --impressao imprime o hash
// do que foi interpretado.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import { lerOrigens, type OrigemMapa, PASTA_BRUTO } from "../mapa/origens";
import {
  buscarArquivo,
  CAMINHO_LOCK,
  CAMINHO_REGISTRO,
  COMMIT_BIBLIA_LIVRE,
  DIR_RAW,
  EDICOES,
  type Edicao,
  type Lock,
  lerLock,
  lerRegistro,
  type Obter,
  sha256,
  urlArquivo,
} from "./fontes";
import { carregarTabela, interpretarF4, mapaDePrefixos, type Versiculo } from "./parser-f4";
import { validarEdicao } from "./validar";

const LOTE = 8;

async function emLotes<T>(itens: readonly T[], f: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < itens.length; i += LOTE) {
    await Promise.all(itens.slice(i, i + LOTE).map(f));
  }
}

export class ErroConjunto extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroConjunto";
  }
}

const SEM_SHA = (id: string, nome: string) =>
  `${id}/${nome}: a origem não tem sha256 fixado (rode pnpm mapa:baixar ${id} --fixar)`;

/** O lock com `conjuntos` regravado a partir dos registros de origem (sem rede); chaves em ordem, determinístico. */
export function lockComConjuntos(lock: Lock, origens: Record<string, OrigemMapa>): Lock {
  const conjuntos: Record<string, Record<string, string>> = {};
  for (const id of Object.keys(origens).sort()) {
    const arquivos: Record<string, string> = {};
    const ordenados = [...(origens[id] as OrigemMapa).arquivos].sort((a, b) =>
      a.nome.localeCompare(b.nome),
    );
    for (const a of ordenados) {
      if (!a.sha256) throw new ErroConjunto(SEM_SHA(id, a.nome));
      arquivos[a.nome] = a.sha256;
    }
    conjuntos[id] = arquivos;
  }
  return { commit: lock.commit, arquivos: lock.arquivos, conjuntos };
}

export type ConjuntoConferido = { id: string; arquivos: number; bruto: "conferido" | "ausente" };

/**
 * Confere os conjuntos do Mapa, offline: toda origem tem entrada em `datasets.yaml` com a licença e o endereço dela
 * iguais aos LIDOS na origem; toda entrada além da Bíblia tem origem; o lock fixa exatamente os arquivos e os sha256 da
 * origem; e o bruto em disco, quando existe, tem o sha256 do lock. Bruto ausente é devolvido como "ausente" (o chamador
 * o declara), nunca como conferido. Todos os problemas saem juntos.
 */
export function conferirConjuntosMapa(entrada: {
  registro: Record<string, unknown>;
  lock: Lock;
  origens: Record<string, OrigemMapa>;
  pastaBruto?: string;
}): ConjuntoConferido[] {
  const { registro, lock, origens } = entrada;
  const pastaBruto = entrada.pastaBruto ?? PASTA_BRUTO;
  const problemas: string[] = [];
  for (const id of Object.keys(registro)) {
    // Crédito dos textos escritos por IA (`usado_em: [mapaIa]`, plano 03-28): sem bruto, logo sem registro de origem.
    const usadoEm = (registro[id] as { usado_em?: unknown } | undefined)?.usado_em;
    if (Array.isArray(usadoEm) && usadoEm.includes("mapaIa")) continue;
    if (id !== "biblia-livre" && !origens[id])
      problemas.push(`${id}: entrada de datasets.yaml sem registro de origem em data/mapa-origens`);
  }
  const saida: ConjuntoConferido[] = [];
  for (const id of Object.keys(origens).sort()) {
    const o = origens[id] as OrigemMapa;
    const e = registro[id] as { licenca?: unknown; url_licenca?: unknown } | undefined;
    if (!e) {
      problemas.push(`${id}: origem sem entrada em datasets.yaml`);
    } else {
      if (e.licenca !== o.licenca.nome)
        problemas.push(
          `${id}: licença do datasets.yaml difere da lida na origem (${String(e.licenca)} contra ${o.licenca.nome})`,
        );
      if (e.url_licenca !== o.licenca.url)
        problemas.push(`${id}: endereço da licença do datasets.yaml difere do lido na origem`);
    }
    const noLock = lock.conjuntos?.[id];
    if (!noLock) {
      problemas.push(`${id}: conjunto fora do lock (rode pnpm ingest:verify --fixar-conjuntos)`);
      continue;
    }
    const nomesLock = Object.keys(noLock).sort().join("|");
    const nomesOrigem = o.arquivos
      .map((a) => a.nome)
      .sort()
      .join("|");
    if (nomesLock !== nomesOrigem)
      problemas.push(`${id}: o lock fixa outros arquivos que o registro de origem`);
    let bruto: ConjuntoConferido["bruto"] = "conferido";
    for (const a of o.arquivos) {
      if (!a.sha256) {
        problemas.push(SEM_SHA(id, a.nome));
        continue;
      }
      if (noLock[a.nome] !== a.sha256)
        problemas.push(`${id}/${a.nome}: sha256 do lock difere do registro de origem`);
      const caminho = path.join(pastaBruto, id, a.nome);
      if (!existsSync(caminho)) {
        bruto = "ausente";
        continue;
      }
      const obtido = sha256(new Uint8Array(readFileSync(caminho)));
      if (obtido !== noLock[a.nome])
        problemas.push(
          `${id}/${a.nome}: sha256 diferente do lock (lock ${noLock[a.nome]}, medido ${obtido})`,
        );
    }
    saida.push({ id, arquivos: o.arquivos.length, bruto });
  }
  if (problemas.length > 0) throw new ErroConjunto(problemas.join("\n"));
  return saida;
}

async function lerLockEm(caminho: string): Promise<Lock> {
  const lock = JSON.parse(await readFile(caminho, "utf8")) as Lock;
  if (lock.commit !== COMMIT_BIBLIA_LIVRE) throw new Error("datasets.lock.json é de outro commit");
  return lock;
}

export type LinhaSaida = {
  edicao: Edicao;
  versiculos: number;
  capitulos: number;
  excecoes: number;
  semTexto: string[];
};

export async function verificar(
  opcoes: {
    atualizarLock?: boolean;
    /** Outro lock (teste de regressão); o padrão é `data/datasets.lock.json`. */
    caminhoLock?: string;
    /** Download injetado (teste); o padrão é o fetch de `buscarArquivo`. */
    obter?: Obter;
    /** Sem os conjuntos do Mapa (só a Bíblia Livre). */
    semConjuntos?: boolean;
  } = {},
): Promise<{
  linhas: LinhaSaida[];
  correcoesAplicadas: number;
  impressao: string;
  conjuntos: ConjuntoConferido[];
}> {
  const caminhoLock = opcoes.caminhoLock ?? CAMINHO_LOCK;
  const registro = await lerRegistro();
  const tabela = carregarTabela();
  const mapa = mapaDePrefixos(tabela);
  const pares = EDICOES.flatMap((edicao) => tabela.map((l) => ({ edicao, arquivo: l.arquivo })));

  if (opcoes.atualizarLock) {
    const arquivos: Record<string, string> = {};
    await emLotes(pares, async ({ edicao, arquivo }) => {
      const r = await buscarArquivo(
        urlArquivo(edicao, arquivo),
        path.join(DIR_RAW, edicao, arquivo),
        undefined,
        opcoes.obter,
      );
      arquivos[`${edicao}/${arquivo}`] = r.sha256;
    });
    const ordenado: Record<string, string> = {};
    for (const k of Object.keys(arquivos).sort()) ordenado[k] = arquivos[k] as string;
    const anterior = await lerLockEm(caminhoLock).catch(() => null);
    const lock: Lock = {
      commit: COMMIT_BIBLIA_LIVRE,
      arquivos: ordenado,
      ...(anterior?.conjuntos ? { conjuntos: anterior.conjuntos } : {}),
    };
    await writeFile(caminhoLock, `${JSON.stringify(lock, null, 2)}\n`);
  }

  const lock = opcoes.caminhoLock ? await lerLockEm(caminhoLock) : await lerLock();
  if (!registro.esperado) throw new Error("datasets.yaml sem esperado");
  const nomesRegistrados = new Set(pares.map((p) => `${p.edicao}/${p.arquivo}`));
  for (const k of Object.keys(lock.arquivos)) {
    if (!nomesRegistrados.has(k))
      throw new Error(`o lock cita arquivo fora da tabela de livros: ${k}`);
  }
  for (const c of registro.correcoes_marcacao) {
    if (!nomesRegistrados.has(`${c.edicao}/${c.arquivo}`)) {
      throw new Error(`correção para arquivo desconhecido: ${c.edicao}/${c.arquivo}`);
    }
  }

  // 1) Tudo baixado e conferido contra o lock antes de interpretar qualquer arquivo.
  const conteudos = new Map<string, Uint8Array>();
  await emLotes(pares, async ({ edicao, arquivo }) => {
    const chaveLock = `${edicao}/${arquivo}`;
    const esperado = lock.arquivos[chaveLock];
    if (!esperado) throw new Error(`o lock não tem ${chaveLock}`);
    const r = await buscarArquivo(
      urlArquivo(edicao, arquivo),
      path.join(DIR_RAW, edicao, arquivo),
      esperado,
      opcoes.obter,
    );
    conteudos.set(chaveLock, r.conteudo);
  });
  if (Object.keys(lock.arquivos).length !== pares.length) {
    throw new Error(
      `o lock tem ${Object.keys(lock.arquivos).length} arquivos, esperava ${pares.length}`,
    );
  }

  // 2) Interpretar e validar, edição por edição.
  const linhas: LinhaSaida[] = [];
  const hash = createHash("sha256");
  const chavesPorEdicao = new Map<Edicao, number[]>();
  let correcoesAplicadas = 0;
  for (const edicao of EDICOES) {
    const todos: Versiculo[] = [];
    for (const l of tabela) {
      const nome = `${edicao}/${l.arquivo}`;
      const correcoes = registro.correcoes_marcacao.filter(
        (c) => c.edicao === edicao && c.arquivo === l.arquivo,
      );
      const rel = { correcoesAplicadas: 0 };
      const texto = new TextDecoder("utf-8", { fatal: true }).decode(conteudos.get(nome));
      const vs = interpretarF4(texto, mapa, correcoes, rel);
      correcoesAplicadas += rel.correcoesAplicadas;
      for (const v of vs) {
        if (Math.floor(v.chave / 1_000_000) !== l.livro) {
          throw new Error(`${nome}: versículo de outro livro (${v.chave})`);
        }
      }
      todos.push(...vs);
    }
    const r = validarEdicao(todos, registro.esperado, edicao);
    linhas.push({
      edicao,
      versiculos: r.versiculos,
      capitulos: r.capitulos,
      excecoes: r.excecoes,
      semTexto: r.semTexto,
    });
    chavesPorEdicao.set(
      edicao,
      todos.map((v) => v.chave),
    );
    hash.update(JSON.stringify([edicao, todos]));
  }
  if (correcoesAplicadas !== registro.correcoes_marcacao.length) {
    throw new Error(
      `${correcoesAplicadas} correções aplicadas, o registro lista ${registro.correcoes_marcacao.length}`,
    );
  }
  const [a, b] = EDICOES.map((e) => chavesPorEdicao.get(e) ?? []);
  if (!a || !b || a.length !== b.length || a.some((k, i) => k !== b[i])) {
    throw new Error("as duas edições não têm o mesmo conjunto de ids");
  }
  // 3) Os conjuntos do Mapa (offline): licença lida na origem, lock e bruto.
  let conjuntos: ConjuntoConferido[] = [];
  if (!opcoes.semConjuntos) {
    const doc = parse(await readFile(CAMINHO_REGISTRO, "utf8")) as Record<string, unknown>;
    conjuntos = conferirConjuntosMapa({ registro: doc, lock, origens: lerOrigens() });
  }
  return { linhas, correcoesAplicadas, impressao: hash.digest("hex"), conjuntos };
}

/** `--fixar-conjuntos`: regrava só `conjuntos` no lock, a partir dos registros de origem. Sem rede. */
export async function fixarConjuntos(caminhoLock: string = CAMINHO_LOCK): Promise<Lock> {
  const lock = await lerLockEm(caminhoLock);
  const novo = lockComConjuntos(lock, lerOrigens());
  await writeFile(caminhoLock, `${JSON.stringify(novo, null, 2)}\n`);
  return novo;
}

async function principal(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--fixar-conjuntos")) {
    const lock = await fixarConjuntos();
    for (const [id, arquivos] of Object.entries(lock.conjuntos ?? {}))
      process.stdout.write(
        `conjunto=${id} arquivos=${Object.keys(arquivos).length} lock=gravado\n`,
      );
  }
  const r = await verificar({ atualizarLock: args.includes("--atualizar-lock") });
  for (const l of r.linhas) {
    process.stdout.write(
      `edicao=${l.edicao} versiculos=${l.versiculos} capitulos=${l.capitulos} excecoes=${l.excecoes}\n`,
    );
  }
  for (const l of r.linhas) {
    for (const ref of l.semTexto)
      process.stdout.write(`sem_texto edicao=${l.edicao} versiculo=${ref}\n`);
  }
  for (const c of r.conjuntos) {
    process.stdout.write(
      c.bruto === "conferido"
        ? `conjunto=${c.id} arquivos=${c.arquivos} lock=ok bruto=conferido\n`
        : `conjunto=${c.id} arquivos=${c.arquivos} lock=ok bruto=NAO_CONFERIDO (bruto ausente em data/raw/mapa/${c.id})\n`,
    );
  }
  if (args.includes("--impressao")) process.stdout.write(`impressao=${r.impressao}\n`);
  process.stdout.write("verificacao: ok\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  principal().catch((erro: unknown) => {
    process.stderr.write(
      `verificacao: FALHOU\n${erro instanceof Error ? erro.message : String(erro)}\n`,
    );
    process.exit(1);
  });
}
