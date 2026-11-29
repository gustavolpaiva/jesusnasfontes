// Conferência dos arquivos versionados das fichas e das propostas de Grau publicadas como "revisadas por IA"
// (`data/acervo-ia/fichas/<slug>.yaml` e `data/acervo-ia/graus.yaml`) contra o lock `data/acervo-ia.lock.json`: sha256, tamanho em
// bytes, `revisao` monótona, orçamento por arquivo e total e tetos de fichas e de Graus. SÓ `node:fs`, `node:crypto`, `yaml` e
// `zod`: nenhum módulo de rede, nenhum de banco. O passo do build chama isto ANTES de abrir qualquer conexão. Mensagem de
// erro nomeia o arquivo ou o slug e traz números, nunca texto de ficha.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as lerYaml } from "yaml";
import { z } from "zod";

export class ErroPublicacaoIa extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroPublicacaoIa";
  }
}

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const PASTA_IA = path.join(RAIZ, "data", "acervo-ia");
export const CAMINHO_LOCK_IA = path.join(RAIZ, "data", "acervo-ia.lock.json");
export const ARQUIVO_DOS_GRAUS = "graus.yaml";
export const PASTA_DAS_FICHAS = "fichas";

const esquemaLock = z
  .object({
    orcamento_arquivo_bytes: z.number().int().min(1),
    orcamento_total_bytes: z.number().int().min(1),
    /** No máximo estas fichas publicadas por este lock (e no banco): passar disso é recusado. */
    teto_fichas: z.number().int().min(1),
    /** No máximo estes Graus propostos publicados por este lock (e no banco). */
    teto_graus: z.number().int().min(1),
    /** Slugs de ficha cuja MARCA o passo tira (a ficha fica no banco). */
    retiradas: z.array(z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/)),
    /**
     * Relógio monótono do conjunto: a maior `revisao` já atribuída a qualquer arquivo deste lock ou dos anteriores, mesmo a de um
     * arquivo que depois saiu. Nunca desce (o preparador a carrega de um lock para o outro). É com ele que o passo reconhece que um
     * build é MAIS ANTIGO que o banco (redeploy de um commit antigo) e então não retira nenhuma marca. Ausente num lock antigo = a
     * maior `revisao` dos arquivos.
     */
    geracao: z.number().int().min(1).optional(),
    /** Caminho relativo a `data/acervo-ia` (`fichas/<slug>.yaml` ou `graus.yaml`) -> o que o arquivo é. */
    arquivos: z.record(
      z.string().regex(/^(fichas\/[a-z0-9]+(-[a-z0-9]+)*\.yaml|graus\.yaml)$/),
      z
        .object({
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
          bytes: z.number().int().min(0),
          // Número monótono: sobe quando o conteúdo do arquivo muda (`acervo:ia:preparar --travar`). É o que o banco compara
          // para nunca levar o conteúdo para trás (build de uma versão anterior, redeploy ou rollback).
          revisao: z.number().int().min(1),
        })
        .strict(),
    ),
  })
  .strict();
export type LockIa = Omit<z.infer<typeof esquemaLock>, "geracao"> & { geracao: number };

export type ArquivoConferido = {
  nome: string;
  caminho: string;
  bytes: number;
  sha256: string;
  revisao: number;
};

export type ResultadoDaConferencia = {
  arquivos: ArquivoConferido[];
  fichas: number;
  graus: number;
  somaBytes: number;
};

export const sha256 = (b: Uint8Array | string) => createHash("sha256").update(b).digest("hex");

export function lerLockIa(caminho: string = CAMINHO_LOCK_IA): LockIa {
  let bruto: unknown;
  try {
    bruto = JSON.parse(readFileSync(caminho, "utf8"));
  } catch {
    throw new ErroPublicacaoIa(
      `lock das fichas e dos Graus ausente ou ilegível: ${path.basename(caminho)}`,
    );
  }
  const r = esquemaLock.safeParse(bruto);
  if (!r.success) {
    const campos = [
      ...new Set(r.error.issues.map((i) => i.path.map(String).join(".") || "(raiz)")),
    ];
    throw new ErroPublicacaoIa(`lock das fichas e dos Graus fora do formato: ${campos.join(", ")}`);
  }
  const maiorRevisao = Math.max(0, ...Object.values(r.data.arquivos).map((a) => a.revisao));
  const geracao = r.data.geracao ?? maiorRevisao;
  if (geracao < maiorRevisao)
    throw new ErroPublicacaoIa(
      "lock das fichas e dos Graus fora do formato: geracao menor que a maior revisao",
    );
  return { ...r.data, geracao };
}

function listar(pasta: string, sufixo: string): string[] {
  if (!existsSync(pasta)) return [];
  return readdirSync(pasta)
    .filter((n) => n.endsWith(sufixo))
    .sort();
}

/** Todos os arquivos que existem em disco sob a pasta, como caminhos relativos (`fichas/x.yaml`, `graus.yaml`). */
export function arquivosEmDisco(pasta: string): string[] {
  const fichas = listar(path.join(pasta, PASTA_DAS_FICHAS), ".yaml").map(
    (n) => `${PASTA_DAS_FICHAS}/${n}`,
  );
  const graus = existsSync(path.join(pasta, ARQUIVO_DOS_GRAUS)) ? [ARQUIVO_DOS_GRAUS] : [];
  // Qualquer outro arquivo ou pasta sob a raiz é lixo que não vai para o repositório público.
  const outros = existsSync(pasta)
    ? readdirSync(pasta).filter((n) => n !== PASTA_DAS_FICHAS && n !== ARQUIVO_DOS_GRAUS)
    : [];
  if (outros.length > 0)
    throw new ErroPublicacaoIa(
      `a pasta das fichas e dos Graus tem ${outros.length} item(ns) fora do contrato (só fichas/ e ${ARQUIVO_DOS_GRAUS})`,
    );
  const estranhas = existsSync(path.join(pasta, PASTA_DAS_FICHAS))
    ? readdirSync(path.join(pasta, PASTA_DAS_FICHAS)).filter((n) => !n.endsWith(".yaml"))
    : [];
  if (estranhas.length > 0)
    throw new ErroPublicacaoIa(
      `a pasta de fichas tem ${estranhas.length} arquivo(s) que não são .yaml`,
    );
  return [...fichas, ...graus];
}

/** Quantas propostas de Grau o arquivo `graus.yaml` traz (lista de entradas, sem interpretar o contrato). */
function contarGraus(caminho: string): number {
  const lido = lerYaml(readFileSync(caminho, "utf8")) as unknown;
  return Array.isArray(lido) ? lido.length : 0;
}

/**
 * Todo arquivo em disco tem de estar no lock, e toda entrada do lock tem de ter o arquivo, com os mesmos bytes e o mesmo
 * sha256; nenhum arquivo passa de `orcamento_arquivo_bytes`, a soma não passa de `orcamento_total_bytes`, as fichas não
 * passam de `teto_fichas` e os Graus não passam de `teto_graus` (todos os limites são inclusivos). Não interpreta o
 * conteúdo como contrato de ficha.
 */
export function verificarPublicacaoIa(
  pasta: string = PASTA_IA,
  lock: LockIa = lerLockIa(),
): ResultadoDaConferencia {
  const emDisco = arquivosEmDisco(pasta);
  const set = new Set(emDisco);
  for (const nome of emDisco) {
    if (!lock.arquivos[nome]) throw new ErroPublicacaoIa(`arquivo ${nome}: fora do lock`);
  }
  for (const nome of Object.keys(lock.arquivos).sort()) {
    if (!set.has(nome))
      throw new ErroPublicacaoIa(`arquivo ${nome}: está no lock, mas o arquivo não existe`);
  }
  const fichas = emDisco.filter((n) => n.startsWith(`${PASTA_DAS_FICHAS}/`)).length;
  if (fichas > lock.teto_fichas)
    throw new ErroPublicacaoIa(
      `fichas: acima de teto_fichas (limite ${lock.teto_fichas}, medido ${fichas})`,
    );

  // Tamanhos e orçamento primeiro (barato, sem ler o conteúdo); o sha256 depois.
  const medidos = emDisco.map((nome) => {
    const caminho = path.join(pasta, nome);
    return { nome, caminho, bytes: statSync(caminho).size };
  });
  let soma = 0;
  for (const m of medidos) {
    const noLock = (lock.arquivos[m.nome] as { bytes: number }).bytes;
    if (m.bytes !== noLock)
      throw new ErroPublicacaoIa(
        `arquivo ${m.nome}: tamanho diferente do lock (lock ${noLock} bytes, medido ${m.bytes} bytes)`,
      );
    if (m.bytes > lock.orcamento_arquivo_bytes)
      throw new ErroPublicacaoIa(
        `arquivo ${m.nome}: acima de orcamento_arquivo_bytes (limite ${lock.orcamento_arquivo_bytes}, medido ${m.bytes})`,
      );
    soma += m.bytes;
  }
  if (soma > lock.orcamento_total_bytes)
    throw new ErroPublicacaoIa(
      `soma acima de orcamento_total_bytes (limite ${lock.orcamento_total_bytes}, medido ${soma})`,
    );

  const arquivos = medidos.map((m) => {
    const esperado = (lock.arquivos[m.nome] as { sha256: string }).sha256;
    const obtido = sha256(readFileSync(m.caminho));
    if (obtido !== esperado)
      throw new ErroPublicacaoIa(
        `arquivo ${m.nome}: sha256 diferente do lock (lock ${esperado}, medido ${obtido})`,
      );
    return {
      ...m,
      sha256: obtido,
      revisao: (lock.arquivos[m.nome] as { revisao: number }).revisao,
    };
  });
  const graus = set.has(ARQUIVO_DOS_GRAUS) ? contarGraus(path.join(pasta, ARQUIVO_DOS_GRAUS)) : 0;
  if (graus > lock.teto_graus)
    throw new ErroPublicacaoIa(
      `Graus: acima de teto_graus (limite ${lock.teto_graus}, medido ${graus})`,
    );
  return { arquivos, fichas, graus, somaBytes: soma };
}
