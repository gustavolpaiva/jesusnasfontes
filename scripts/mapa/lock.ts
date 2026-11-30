// Lock dos DERIVADOS do Mapa (`data/mapa-derivados.lock.json`) e dos dados de IA (`data/mapa-ia.lock.json`),
// FUND-03, D-18, T-03-14: o que o build lê é só o que o lock confere, dentro do orçamento, com geração
// monótona. Só `node:fs`, `node:crypto` e `zod` — NENHUMA rede — para o carregador (plano 16) importar antes
// de abrir qualquer conexão. `conferirLock` reprova: arquivo da pasta fora do lock, arquivo do lock ausente,
// sha256 ou bytes diferentes, arquivo vazio (`test -s` lógico), arquivo ou total acima do orçamento e
// `geracao` menor que a anterior. `travar` regrava só quando o conteúdo mudou, sobe `geracao` em 1 (nunca
// desce) e serializa de forma determinística: chaves ordenadas, LF, quebra de linha final, sem data.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export class ErroLock extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroLock";
  }
}

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export type AlvoLock = "derivados" | "ia";

export type ConfigAlvo = {
  /** Pasta física dos arquivos (em produção, dentro de `data/`). */
  pasta: string;
  /** Caminho do lock (em produção, dentro de `data/`, FORA da pasta escaneada). */
  caminhoLock: string;
  /** Prefixo das chaves do lock: caminho relativo a `data/` (`mapa-derivados/...`). */
  prefixo: string;
  orcamentoArquivoBytes: number;
  orcamentoTotalBytes: number;
};

/** Orçamentos da fase (D-18): 2 MiB por arquivo e 6 MiB no total para derivados; 1 MiB e 1 MiB para IA. */
export const ALVOS: Record<AlvoLock, ConfigAlvo> = {
  derivados: {
    pasta: path.join(RAIZ, "data", "mapa-derivados"),
    caminhoLock: path.join(RAIZ, "data", "mapa-derivados.lock.json"),
    prefixo: "mapa-derivados",
    orcamentoArquivoBytes: 2 * 1024 * 1024,
    orcamentoTotalBytes: 6 * 1024 * 1024,
  },
  ia: {
    pasta: path.join(RAIZ, "data", "mapa-ia"),
    caminhoLock: path.join(RAIZ, "data", "mapa-ia.lock.json"),
    prefixo: "mapa-ia",
    orcamentoArquivoBytes: 1024 * 1024,
    orcamentoTotalBytes: 1024 * 1024,
  },
};

/**
 * Caminho de derivado relativo à pasta do alvo: segmentos kebab minúsculos com uma extensão minúscula, sem
 * ponto inicial (nada de arquivo oculto, maiúscula ou separador estranho). O mesmo padrão vale para a chave
 * do lock, que é `${prefixo}/${caminho}` — o caminho relativo a `data/`.
 */
const CAMINHO_DE_DERIVADO = /^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*\.[a-z0-9]+$/;

const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/, "sha256 em hexadecimal minúsculo");

const esquemaEntrada = z
  .strictObject({
    sha256: sha256Hex,
    bytes: z.number().int().min(1),
    origem_id: z
      .string()
      .regex(/^[a-z0-9-]+$/, "origem_id deve usar só letras minúsculas, números e hífen"),
    bruto_sha256: sha256Hex,
    /**
     * Só no alvo `ia` (conferido em `lerLock`): o arquivo foi escrito por modelo e não tem bruto de origem. Em vez do
     * sha256 de um bruto, `bruto_sha256` repete o sha256 do próprio arquivo. Nunca vale no alvo `derivados`.
     */
    sem_bruto: z.literal(true).optional(),
  })
  .refine((e) => !e.sem_bruto || e.bruto_sha256 === e.sha256, {
    path: ["bruto_sha256"],
    message: "entrada sem bruto repete o sha256 do próprio arquivo",
  });

const esquemaLock = z.strictObject({
  orcamento_arquivo_bytes: z.number().int().min(1),
  orcamento_total_bytes: z.number().int().min(1),
  geracao: z.number().int().min(1),
  derivados: z.record(z.string().regex(CAMINHO_DE_DERIVADO), esquemaEntrada),
});

export type EntradaLock = z.infer<typeof esquemaEntrada>;
export type LockMapa = z.infer<typeof esquemaLock>;

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

export function lerLock(alvo: AlvoLock, caminho: string = ALVOS[alvo].caminhoLock): LockMapa {
  let bruto: unknown;
  try {
    bruto = JSON.parse(readFileSync(caminho, "utf8"));
  } catch {
    throw new ErroLock(`lock do alvo ${alvo} ausente ou ilegível: ${path.basename(caminho)}`);
  }
  const r = esquemaLock.safeParse(bruto);
  if (!r.success) {
    const campos = [
      ...new Set(r.error.issues.map((i) => i.path.map(String).join(".") || "(raiz)")),
    ];
    throw new ErroLock(`lock do alvo ${alvo} fora do formato: ${campos.join(", ")}`);
  }
  const config = ALVOS[alvo];
  // O orçamento é decisão da fase, não do arquivo: lock que o declara diferente está fora do contrato.
  if (r.data.orcamento_arquivo_bytes !== config.orcamentoArquivoBytes)
    throw new ErroLock(
      `lock do alvo ${alvo}: orcamento_arquivo_bytes ${r.data.orcamento_arquivo_bytes} difere do configurado (${config.orcamentoArquivoBytes})`,
    );
  if (r.data.orcamento_total_bytes !== config.orcamentoTotalBytes)
    throw new ErroLock(
      `lock do alvo ${alvo}: orcamento_total_bytes ${r.data.orcamento_total_bytes} difere do configurado (${config.orcamentoTotalBytes})`,
    );
  for (const [chave, entrada] of Object.entries(r.data.derivados)) {
    if (!chave.startsWith(`${config.prefixo}/`))
      throw new ErroLock(`chave ${chave} fora da pasta ${config.prefixo} do lock do alvo ${alvo}`);
    // Derivado sempre vem de um bruto conferido (FUND-03): a exceção "sem bruto" é só dos textos de IA.
    if (entrada.sem_bruto && alvo !== "ia")
      throw new ErroLock(
        `chave ${chave}: entrada sem bruto de origem só vale no alvo ia (alvo ${alvo})`,
      );
  }
  return r.data;
}

/** Todos os arquivos da pasta, como caminhos relativos a ela; item fora do contrato reprova alto. */
function listarRelativos(pasta: string): string[] {
  if (!existsSync(pasta)) return [];
  const saida: string[] = [];
  const visitar = (dir: string, prefixo: string) => {
    for (const nome of readdirSync(dir).sort()) {
      const caminho = path.join(dir, nome);
      const st = statSync(caminho);
      if (st.isDirectory()) visitar(caminho, `${prefixo}${nome}/`);
      else saida.push(`${prefixo}${nome}`);
    }
  };
  visitar(pasta, "");
  for (const relativo of saida) {
    if (!CAMINHO_DE_DERIVADO.test(relativo))
      throw new ErroLock(`item fora do contrato na pasta do alvo: ${relativo}`);
  }
  return saida;
}

const chaveDe = (alvo: AlvoLock, relativo: string) => `${ALVOS[alvo].prefixo}/${relativo}`;

function entradaDe(lock: LockMapa, chave: string): EntradaLock {
  const entrada = lock.derivados[chave];
  if (!entrada) throw new ErroLock(`derivado ${chave}: fora do lock`);
  return entrada;
}

export type OpcoesConferir = {
  pasta?: string;
  caminhoLock?: string;
  /** Geração já conhecida (a do lock anterior ou a registrada no banco): lock menor reprova. */
  geracaoAnterior?: number;
};

/**
 * Confere a pasta do alvo contra o lock, offline: arquivo fora do lock, arquivo do lock ausente, sha256 ou
 * bytes diferentes, arquivo vazio, arquivo ou total acima do orçamento e `geracao` menor que a anterior.
 * Barato primeiro (tamanhos e orçamento, sem ler conteúdo); sha256 depois. Devolve o lock conferido.
 */
export function conferirLock(alvo: AlvoLock, opcoes: OpcoesConferir = {}): LockMapa {
  const lock = lerLock(alvo, opcoes.caminhoLock);
  const pasta = opcoes.pasta ?? ALVOS[alvo].pasta;
  const emDisco = listarRelativos(pasta);
  const chaves = emDisco.map((r) => chaveDe(alvo, r));
  const conjunto = new Set(chaves);

  for (const chave of chaves) entradaDe(lock, chave);
  for (const chave of Object.keys(lock.derivados).sort()) {
    if (!conjunto.has(chave))
      throw new ErroLock(`derivado ${chave}: está no lock, mas o arquivo não existe`);
  }

  let soma = 0;
  for (const relativo of emDisco) {
    const chave = chaveDe(alvo, relativo);
    const entrada = entradaDe(lock, chave);
    const tamanho = statSync(path.join(pasta, relativo)).size;
    if (tamanho === 0) throw new ErroLock(`derivado ${chave}: arquivo vazio`);
    if (tamanho !== entrada.bytes)
      throw new ErroLock(
        `derivado ${chave}: tamanho diferente do lock (lock ${entrada.bytes} bytes, medido ${tamanho} bytes)`,
      );
    if (tamanho > lock.orcamento_arquivo_bytes)
      throw new ErroLock(
        `derivado ${chave}: acima de orcamento_arquivo_bytes (limite ${lock.orcamento_arquivo_bytes}, medido ${tamanho})`,
      );
    soma += tamanho;
  }
  if (soma > lock.orcamento_total_bytes)
    throw new ErroLock(
      `derivados: soma acima de orcamento_total_bytes (limite ${lock.orcamento_total_bytes}, medido ${soma})`,
    );

  for (const relativo of emDisco) {
    const chave = chaveDe(alvo, relativo);
    const entrada = entradaDe(lock, chave);
    const obtido = sha256(new Uint8Array(readFileSync(path.join(pasta, relativo))));
    if (obtido !== entrada.sha256)
      throw new ErroLock(
        `derivado ${chave}: sha256 diferente do lock (lock ${entrada.sha256}, medido ${obtido})`,
      );
  }

  if (opcoes.geracaoAnterior !== undefined && lock.geracao < opcoes.geracaoAnterior)
    throw new ErroLock(
      `geracao ${lock.geracao} menor que a anterior ${opcoes.geracaoAnterior} (a geração nunca desce)`,
    );
  return lock;
}

/**
 * Origem de um arquivo novo ou mudado: ou o bruto de que ele veio (`bruto_sha256`), ou, SÓ no alvo `ia`, a declaração
 * de que é texto escrito por modelo e não tem bruto (`sem_bruto: true`). Um ou outro, nunca os dois.
 */
export type MetadadoDeOrigem =
  | { origem_id: string; bruto_sha256: string; sem_bruto?: undefined }
  | { origem_id: string; sem_bruto: true; bruto_sha256?: undefined };

/** Origem própria dos textos escritos por IA no Mapa: a chave da entrada em `data/datasets.yaml` (o crédito que o carregador confere). */
export const ORIGEM_DOS_TEXTOS_DE_IA = "textos-ia-mapa";

export type OpcoesTravar = {
  pasta?: string;
  caminhoLock?: string;
  /**
   * Metadados de origem dos arquivos NOVOS ou MUDADOS (chave relativa a `data/`): quem os produziu sabe de
   * qual bruto vieram. Arquivo inalterado fica com a entrada que já está no lock; novo ou mudado sem
   * metadados reprova (rode `mapa:derivar` do conjunto).
   */
  metadados?: Record<string, MetadadoDeOrigem>;
};

/**
 * Metadados explícitos, um por arquivo da pasta do alvo `ia`, declarando-os escritos por modelo e sem bruto. Quem
 * chama é o `mapa:travar ia`, depois da auditoria de cada arquivo (plano 03-28); o alvo `derivados` não tem este caminho.
 */
export function metadadosSemBruto(
  origemId: string = ORIGEM_DOS_TEXTOS_DE_IA,
  pasta: string = ALVOS.ia.pasta,
): Record<string, MetadadoDeOrigem> {
  const saida: Record<string, MetadadoDeOrigem> = {};
  for (const relativo of listarRelativos(pasta))
    saida[chaveDe("ia", relativo)] = { origem_id: origemId, sem_bruto: true };
  return saida;
}

export type ResultadoTravar = { mudou: boolean; geracao: number };

/** Serialização determinística: chaves ordenadas, LF, quebra de linha final, sem data. */
function serializar(lock: LockMapa): string {
  const ordenado: Record<string, EntradaLock> = {};
  for (const chave of Object.keys(lock.derivados).sort()) {
    const entrada = lock.derivados[chave];
    if (entrada) ordenado[chave] = entrada;
  }
  return `${JSON.stringify(
    {
      orcamento_arquivo_bytes: lock.orcamento_arquivo_bytes,
      orcamento_total_bytes: lock.orcamento_total_bytes,
      geracao: lock.geracao,
      derivados: ordenado,
    },
    null,
    2,
  )}\n`;
}

/**
 * Regrava o lock do alvo a partir da pasta. Arquivo inalterado mantém a entrada (e os metadados) que já
 * estava; novo ou mudado precisa de metadados. Só regrava quando o conteúdo mudou; quando mudou, a geração
 * sobe 1 — e nunca desce. Orçamento e `test -s` valem na gravação: lock com estouro não nasce.
 */
export function travar(alvo: AlvoLock, opcoes: OpcoesTravar = {}): ResultadoTravar {
  const config = ALVOS[alvo];
  const pasta = opcoes.pasta ?? config.pasta;
  const caminhoLock = opcoes.caminhoLock ?? config.caminhoLock;
  const emDisco = listarRelativos(pasta);
  const anterior = existsSync(caminhoLock) ? lerLock(alvo, caminhoLock) : undefined;

  const derivados: Record<string, EntradaLock> = {};
  let soma = 0;
  for (const relativo of emDisco) {
    const chave = chaveDe(alvo, relativo);
    const tamanho = statSync(path.join(pasta, relativo)).size;
    if (tamanho === 0) throw new ErroLock(`derivado ${chave}: arquivo vazio`);
    if (tamanho > config.orcamentoArquivoBytes)
      throw new ErroLock(
        `derivado ${chave}: acima de orcamento_arquivo_bytes (limite ${config.orcamentoArquivoBytes}, medido ${tamanho})`,
      );
    soma += tamanho;
    if (soma > config.orcamentoTotalBytes)
      throw new ErroLock(
        `derivados: soma acima de orcamento_total_bytes (limite ${config.orcamentoTotalBytes}, medido ${soma})`,
      );
    const antiga = anterior?.derivados[chave];
    if (
      antiga &&
      antiga.sha256 === sha256(new Uint8Array(readFileSync(path.join(pasta, relativo)))) &&
      antiga.bytes === tamanho
    ) {
      derivados[chave] = antiga;
      continue;
    }
    const m = opcoes.metadados?.[chave];
    if (!m)
      throw new ErroLock(
        `derivado ${chave}: ${antiga ? "mudou" : "novo"} sem metadados de origem (rode mapa:derivar do conjunto que o produziu)`,
      );
    const obtido = sha256(new Uint8Array(readFileSync(path.join(pasta, relativo))));
    if (m.sem_bruto !== undefined) {
      if (m.sem_bruto !== true || m.bruto_sha256 !== undefined)
        throw new ErroLock(
          `derivado ${chave}: metadados de origem contraditórios (sem_bruto e bruto_sha256)`,
        );
      if (alvo !== "ia")
        throw new ErroLock(
          `derivado ${chave}: arquivo sem bruto de origem só é aceito no alvo ia (alvo ${alvo})`,
        );
      derivados[chave] = {
        sha256: obtido,
        bytes: tamanho,
        origem_id: m.origem_id,
        bruto_sha256: obtido,
        sem_bruto: true,
      };
      continue;
    }
    if (!sha256Hex.safeParse(m.bruto_sha256).success)
      throw new ErroLock(`derivado ${chave}: metadados sem bruto_sha256 válido`);
    derivados[chave] = {
      sha256: obtido,
      bytes: tamanho,
      origem_id: m.origem_id,
      bruto_sha256: m.bruto_sha256,
    };
  }

  const mudou =
    anterior === undefined
      ? emDisco.length > 0
      : emDisco.length !== Object.keys(anterior.derivados).length ||
        Object.keys(derivados).some((c) => {
          const nova = derivados[c];
          const velha = anterior.derivados[c];
          return !nova || !velha || velha.sha256 !== nova.sha256 || velha.bytes !== nova.bytes;
        });
  if (!mudou && anterior) return { mudou: false, geracao: anterior.geracao };
  if (emDisco.length === 0 && !anterior) return { mudou: false, geracao: 0 };

  const geracao = (anterior?.geracao ?? 0) + 1;
  if (anterior && geracao < anterior.geracao)
    throw new ErroLock(
      `geracao ${geracao} menor que a anterior ${anterior.geracao} (a geração nunca desce)`,
    );
  const novo: LockMapa = {
    orcamento_arquivo_bytes: config.orcamentoArquivoBytes,
    orcamento_total_bytes: config.orcamentoTotalBytes,
    geracao,
    derivados,
  };
  writeFileSync(caminhoLock, serializar(novo));
  return { mudou: true, geracao };
}
