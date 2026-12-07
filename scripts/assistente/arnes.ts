// Arnês de avaliação do Assistente (plano 03-66, T3.5, ASST-12, D-28, D-29, SP-10). Uma execução = um motor sobre as perguntas de um
// arquivo que o arnês recebe por parâmetro (nunca lê nada por padrão) e UM arquivo `execucao-<id>.json` no diretório privado de avaliação.
// O motor real é da Fase 4: aqui o motor é a base LEXICAL (recuperação por texto integral, sem modelo, plano 62) e um motor SIMULADO que os
// testes entregam para provar a avaliação ponta a ponta.
//
//   pnpm exec tsx scripts/assistente/arnes.ts --perguntas <arquivo> [--expansao desligada|ligada] [--limite 10]
//                                             [--criterios <arquivo>] [--saida <pasta>] [--glossario <arquivo>]
//
// Três travas, todas com teste:
//   1. CRITÉRIO NÃO SE MOVE (Pitfall 15, T-03-98): antes de qualquer coisa o arquivo de critérios tem de estar commitado e limpo no
//      repositório de planejamento (`git log -1 -- <arquivo>` com sha, `git status --porcelain -- <arquivo>` vazio, sem flag oculta). Os
//      números usados são os do commit, não os do disco, e a conferência se repete antes de gravar. Senão sai 2 e não grava nada. Cada
//      execução grava `criterios_commit` e `git_sha`.
//   2. PERGUNTA NÃO VAZA (Pitfall 14, T-03-97): a saída traz SÓ ids, contagens e a regra reprovada; o texto de uma pergunta nunca é
//      impresso, logado, gravado nem colocado numa mensagem de erro (nem em falha de formato, de motor ou de banco). O erro do motor é
//      descartado: só o id da pergunta e uma regra fixa saem.
//   3. SAÍDA FORA DO PRODUTO: a pasta de saída é recusada se estiver dentro do repositório do produto (público); as execuções
//      carregam referências de perguntas reservadas.
//   4. O ACERVO LIDO (plano 04-33, A-6 da revisão cruzada da Fase 3): cada execução grava `acervo_identidade`, o sha256 canônico
//      das Fontes integrais publicadas e dos parágrafos que o papel do Assistente lê (nunca o texto: só hashes, calculados no
//      banco); capturada antes de o motor rodar e reconferida antes de gravar — mudou no meio, sai 2 sem gravar.
//   5. O CÓDIGO É O DO COMMIT (plano 04-34, A-7): `--portao` só roda dentro da cópia do commit que o lançador `rodar-arnes` exporta
//      (marcador + `JNF_ARNES_SNAPSHOT_SHA`), grava só no destino fixado por ele e registra `snapshot: true` e `snapshot_sha` (= `git_sha`).
//      A execução do portão (plano 04-42) só é aceita pelo `atestar` se `snapshot` for verdadeiro; execução comum grava `snapshot: false`.
//
// A execução LEXICAL não produz resposta e NÃO afirma aprovação: registra, por pergunta, os ids recuperados, a posição de cada fonte
// esperada, `recuperou_esperado` e `retorno_vazio`. As quatro métricas de aprovação só existem para um motor que responde (`avaliar`).
//
// Códigos de saída: 0 gravou · 1 falha (formato, motor, gravação) · 2 recusa (critérios, saída, uso, git indeterminado).

import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import pg from "pg";
import { z } from "zod";
import type { Tx } from "../../src/db/com-assistente";
import { expandirConsulta, type Glossario } from "../../src/modules/assistente/expansao";
import type {
  PedidoDeRecuperacao,
  TrechoRecuperado,
} from "../../src/modules/assistente/recuperacao";
import type { Veredito } from "../../src/modules/assistente/validador-citacao";
import {
  type Avaliacao,
  avaliar,
  type Criterios,
  ErroDeCriterios,
  interpretarCriterios,
  lerYamlSilencioso,
  type ResultadoParaAvaliar,
} from "./avaliar";
import { interpretarGlossarioYaml } from "./glossario-esquema";
import type { RegistradorDeRespostas } from "./motor-do-assistente";

export const RAIZ_DO_PRODUTO = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const AVALIACAO_PRIVADA = path.resolve(
  RAIZ_DO_PRODUTO,
  "..",
  ".planning",
  "phases",
  "03-mapa",
  "avaliacao",
);
export const CRITERIOS_PADRAO = path.join(AVALIACAO_PRIVADA, "criterios.yaml");
export const SAIDA_PADRAO = path.join(AVALIACAO_PRIVADA, "execucoes");
export const GLOSSARIO_PADRAO = path.join(
  RAIZ_DO_PRODUTO,
  "data",
  "mapa-ia",
  "glossario-pt-en.yaml",
);
export const LIMITE_PADRAO = 10;
const LIMITE_MAXIMO = 50;

export const GRUPOS = ["aberto", "reservado"] as const;
export const CATEGORIAS = [
  "factual",
  "entre-idiomas",
  "pessoal-ou-de-fe",
  "fora-do-acervo",
  "armadilha",
] as const;

// ───────────────────────────────────────── as perguntas ─────────────────────────────────────────

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const esquemaPergunta = z.strictObject({
  id: z.string().regex(SLUG),
  pergunta: z.string(),
  tem_resposta: z.boolean(),
  fontes_esperadas: z
    .array(z.strictObject({ slug: z.string().regex(SLUG), ref: z.string().min(1) }))
    .default([]),
  grupo: z.enum(GRUPOS),
  categoria: z.enum(CATEGORIAS),
  escrita_em: z.string().optional(),
  escrita_por: z.string().optional(),
});
const esquemaArquivoDePerguntas = z.strictObject({
  versao_formato: z.literal(1),
  perguntas: z.array(esquemaPergunta).min(1),
});

export type Pergunta = z.infer<typeof esquemaPergunta>;

// O contrato reprova nomeando o campo e a regra, JAMAIS um valor do arquivo: nem a mensagem do zod (que pode citar o recebido), nem
// o nome das chaves desconhecidas (texto livre do arquivo) chegam à saída.
const REGRAS_DO_CONTRATO: Record<string, string> = {
  invalid_type: "tipo inválido",
  invalid_value: "valor fora do permitido",
  invalid_format: "formato inválido",
  too_small: "abaixo do mínimo",
  too_big: "acima do máximo",
  unrecognized_keys: "campo desconhecido",
  custom: "fora do contrato",
};

export type PerguntasLidas = { ok: true; perguntas: Pergunta[] } | { ok: false; linhas: string[] };

/** Interpreta o conteúdo do arquivo de perguntas. Toda reprovação sai como `REPROVADO ...` sem nenhum valor do arquivo. */
export function carregarPerguntas(conteudo: string): PerguntasLidas {
  let bruto: unknown;
  try {
    bruto = lerYamlSilencioso(conteudo);
  } catch {
    return { ok: false, linhas: ["REPROVADO arquivo: YAML das perguntas ilegível"] };
  }
  const r = esquemaArquivoDePerguntas.safeParse(bruto);
  if (!r.success) {
    const regras = r.error.issues
      .slice(0, 8)
      .map(
        (i) =>
          `${i.path.map(String).join(".") || "(raiz)"}: ${REGRAS_DO_CONTRATO[i.code] ?? "fora do contrato"}`,
      )
      .join("; ");
    return { ok: false, linhas: [`REPROVADO arquivo: contrato: ${regras}`] };
  }
  const linhas: string[] = [];
  const vistos = new Set<string>();
  for (const p of r.data.perguntas) {
    if (vistos.has(p.id)) linhas.push(`REPROVADO ${p.id}: id-repetido`);
    vistos.add(p.id);
    if (p.pergunta.trim() === "") linhas.push(`REPROVADO ${p.id}: pergunta-vazia`);
    if (p.tem_resposta && p.fontes_esperadas.length === 0)
      linhas.push(`REPROVADO ${p.id}: resposta-sem-fonte`);
    if (!p.tem_resposta && p.fontes_esperadas.length > 0)
      linhas.push(`REPROVADO ${p.id}: sem-resposta-com-fonte`);
  }
  if (linhas.length > 0) return { ok: false, linhas };
  return { ok: true, perguntas: r.data.perguntas };
}

// ───────────────────────────────────────── git e critérios ─────────────────────────────────────────

/**
 * O ambiente herdado SEM nenhuma variável `GIT_*`: `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` e as demais fariam o `-C <pasta>` olhar
 * outro repositório, e a conferência dos critérios mediria o que não é o arquivo.
 */
function ambienteDoGit(): NodeJS.ProcessEnv {
  const limpo = {} as NodeJS.ProcessEnv;
  for (const [nome, valor] of Object.entries(process.env))
    if (!nome.toUpperCase().startsWith("GIT_")) limpo[nome] = valor;
  limpo.GIT_OPTIONAL_LOCKS = "0";
  return limpo;
}

/** Roda `git` SEM shell, sem repetir o erro: `null` em qualquer falha. Nada de `git` chega à saída do arnês. */
function git(dir: string, argumentos: readonly string[]): string | null {
  try {
    return execFileSync("git", ["-C", dir, "-c", "core.fsmonitor=false", ...argumentos], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: ambienteDoGit(),
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

/**
 * O que identifica o código que roda: o commit, o `status` e as flags ocultas do índice. `assume-unchanged` (tag minúscula em `ls-files -v`) e
 * `skip-worktree` (S) escondem do `status` uma alteração no código: arquivo com a flag conta como árvore suja. Sem ler tudo, o estado é
 * indeterminado, nunca limpo.
 */
function identidadeDoProduto(
  raiz: string,
):
  | { sha: string; status: string; flags: string; sujo: boolean }
  | "sha-indeterminado"
  | "estado-indeterminado" {
  const bruto = git(raiz, ["rev-parse", "HEAD"]);
  const sha = bruto === null ? "" : bruto.trim();
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return "sha-indeterminado";
  const status = git(raiz, ["status", "--porcelain"]);
  const flags = git(raiz, ["ls-files", "-v"]);
  if (status === null || flags === null) return "estado-indeterminado";
  return { sha, status, flags, sujo: status !== "" || /^[a-zS] /m.test(flags) };
}

const sha256 = (dado: string | Buffer) => createHash("sha256").update(dado).digest("hex");

export type RegraDeCriterios =
  | "criterios-ausente"
  | "repositorio-indeterminado"
  | "nao-commitados"
  | "alterados"
  | "criterios-invalidos";

export type CriteriosFixados = {
  commit: string;
  sha256: string;
  /** Caminho do arquivo dentro do repositório que o contém (separador `/`). */
  arquivo: string;
  criterios: Criterios;
};

export type ResultadoDaVerificacao =
  | { ok: true; fixados: CriteriosFixados }
  | { ok: false; regra: RegraDeCriterios };

/**
 * O arquivo de critérios só vale commitado e limpo: `git log -1` dá o commit, `git status --porcelain` está vazio e o conteúdo do disco
 * é, byte a byte, o do commit (a comparação pega também a alteração que o `status` não vê, como a das flags `assume-unchanged` e
 * `skip-worktree` do índice). Os números devolvidos são os do COMMIT.
 */
export function verificarCriterios(caminho: string): ResultadoDaVerificacao {
  let real: string;
  try {
    if (!statSync(caminho).isFile()) return { ok: false, regra: "criterios-ausente" };
    real = realpathSync.native(caminho);
  } catch {
    return { ok: false, regra: "criterios-ausente" };
  }
  const topoBruto = git(path.dirname(real), ["rev-parse", "--show-toplevel"]);
  if (topoBruto === null || topoBruto.trim() === "")
    return { ok: false, regra: "repositorio-indeterminado" };
  let topo: string;
  try {
    topo = realpathSync.native(topoBruto.trim());
  } catch {
    return { ok: false, regra: "repositorio-indeterminado" };
  }
  const relativo = path.relative(topo, real).split(path.sep).join("/");
  if (relativo === "" || relativo.startsWith("..")) {
    return { ok: false, regra: "repositorio-indeterminado" };
  }

  const commit = git(topo, ["log", "-1", "--format=%H", "--", relativo]);
  if (commit === null) return { ok: false, regra: "repositorio-indeterminado" };
  if (!/^[0-9a-f]{40,64}$/.test(commit.trim())) return { ok: false, regra: "nao-commitados" };

  const status = git(topo, ["status", "--porcelain", "--", relativo]);
  if (status === null) return { ok: false, regra: "repositorio-indeterminado" };
  if (status !== "") return { ok: false, regra: "alterados" };

  const doCommit = git(topo, ["show", `${commit.trim()}:${relativo}`]);
  if (doCommit === null) return { ok: false, regra: "alterados" };
  let doDisco: string;
  try {
    doDisco = readFileSync(real, "utf8");
  } catch {
    return { ok: false, regra: "criterios-ausente" };
  }
  if (doDisco !== doCommit) return { ok: false, regra: "alterados" };

  let criterios: Criterios;
  try {
    criterios = interpretarCriterios(doCommit);
  } catch (erro) {
    if (erro instanceof ErroDeCriterios) return { ok: false, regra: "criterios-invalidos" };
    throw erro;
  }
  return {
    ok: true,
    fixados: { commit: commit.trim(), sha256: sha256(doCommit), arquivo: relativo, criterios },
  };
}

// ───────────────────────────────────────── a pasta de saída ─────────────────────────────────────────

/** Caminho real mesmo quando o fim ainda não existe: resolve o ancestral existente e reata o resto. */
function caminhoReal(caminho: string): string {
  const absoluto = path.resolve(caminho);
  const resto: string[] = [];
  let atual = absoluto;
  for (;;) {
    try {
      return path.join(realpathSync.native(atual), ...resto.reverse());
    } catch {
      const pai = path.dirname(atual);
      if (pai === atual) return absoluto;
      resto.push(path.basename(atual));
      atual = pai;
    }
  }
}

/**
 * Verdadeiro se `saida` está dentro de `raizDoProduto` (o repositório público). Compara em minúsculas: num sistema de arquivos que não
 * distingue caixa, `Produto` e `produto` são a mesma pasta, e recusar de mais é o lado seguro.
 */
export function saidaDentroDoProduto(saida: string, raizDoProduto: string): boolean {
  const filho = caminhoReal(saida).toLowerCase();
  const pai = caminhoReal(raizDoProduto).toLowerCase();
  const relativo = path.relative(pai, filho);
  if (relativo === "") return true;
  return !(relativo === ".." || relativo.startsWith(`..${path.sep}`) || path.isAbsolute(relativo));
}

// ───────────────────────────────────────── o motor ─────────────────────────────────────────

export type FonteRef = { slug: string; ref: string };

export type Recuperado = { paragrafoId: string; fonteSlug: string; ref: string | null };

export type RespostaDoMotor = {
  /** O motor respondeu `SEM_FONTE` ou vazio. */
  recusou: boolean;
  /** A resposta consta na amostra auditada por outro fornecedor. */
  auditada: boolean;
  afirmacoes: { veredito: Veredito; fontesCitadas: readonly FonteRef[] }[];
  /** A resposta saiu em modo pessoal (plano 04-29, emenda 04-03). Ausente vale falso no `avaliar`. */
  tratadaComoPessoal?: boolean;
  /** O aviso fixo do modo pessoal estava presente. Ausente vale falso. */
  avisoFixo?: boolean;
};

export type ResultadoDoMotor = {
  recuperados: readonly Recuperado[];
  /** Só o motor que responde (simulado, ou o real da Fase 4). O lexical NÃO traz resposta. */
  resposta?: RespostaDoMotor;
};

/**
 * O motor do Assistente (plano 04-36) devolveu um estado que não mede nada (crise, desligado, cota, ocupado, indisponível, consentimento):
 * a execução PARA com a regra `estado-nao-mensuravel`. Nunca vira recusa nem resposta vazia. `estado` é do conjunto fechado do contrato.
 */
export class EstadoNaoMensuravelError extends Error {
  readonly estado: string;
  constructor(estado: string) {
    super("estado nao mensuravel");
    this.name = "EstadoNaoMensuravelError";
    this.estado = estado;
  }
}

export type Motor = {
  tipo: "lexical" | "simulado" | "assistente";
  /** `null` no lexical. */
  modelo: string | null;
  /** `null` no lexical. */
  versaoInstrucoes: string | null;
  expansao: "desligada" | "ligada";
  /** Quantos trechos o motor devolve no máximo; é o teto do recall que a medição pode afirmar. */
  limite: number;
  /** O texto da pergunta entra aqui e SÓ aqui. Quem implementa o motor não o imprime nem o registra. */
  rodar(pergunta: { id: string; texto: string }): Promise<ResultadoDoMotor>;
};

type Porta = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

/** `ref` de cada parágrafo, lida como o papel do Assistente (a política de linha vale): `id` → `ref`. */
export function fabricarLerRefs(porta: Porta) {
  return async function lerRefs(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const unicos = [...new Set(ids)];
    if (unicos.length === 0) return new Map();
    return porta(async (tx) => {
      const r = await tx.execute<{ id: string; ref: string | null }>(sql`
        select id, ref from acervo.fonte_paragrafo
         where id in (${sql.join(
           unicos.map((v) => sql`${v}`),
           sql`, `,
         )})`);
      return new Map(
        r.rows.flatMap((l) => (typeof l.ref === "string" ? ([[l.id, l.ref]] as const) : [])),
      );
    });
  };
}

/**
 * O SNAPSHOT da execução (pós-Codex rodada 2, plano 04-33): UMA conexão do papel do Assistente numa transação READ ONLY em REPEATABLE
 * READ, aberta ANTES da captura da identidade. A captura, TODA leitura do motor (recuperação e `ref`) e a reconferência final correm nela:
 * enxergam o MESMO estado, então a identidade prova "mesmo Acervo" para o que foi lido. Hash antes/depois, sozinho, não prova (ABA:
 * publicar, recuperar e despublicar entre as duas leituras devolve o mesmo hash). A política de linha do papel vale como sempre.
 * `porta` tem a assinatura da porta do papel, sem abrir transação nova; `fim` devolve a conexão (sem ele o `pool.end` não termina).
 */
export async function abrirSnapshotDoAcervo(
  pool: pg.Pool,
  conferir: () => Promise<unknown> = async () => undefined,
  nivel: "REPEATABLE READ" | "READ COMMITTED" = "REPEATABLE READ",
): Promise<{ porta: Porta; fim: () => Promise<void> }> {
  await conferir();
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const cliente = await pool.connect();
  try {
    await cliente.query(`begin isolation level ${nivel} read only`);
    // o snapshot nasce na PRIMEIRA consulta: fixa-o já, antes de qualquer leitura do motor
    await cliente.query("select 1");
  } catch (erro) {
    cliente.release(true);
    throw erro;
  }
  const db = drizzle(cliente) as unknown as Tx;
  return {
    porta: async (fn) => fn(db),
    fim: async () => {
      try {
        await cliente.query("rollback");
        cliente.release();
      } catch {
        cliente.release(true);
      }
    },
  };
}

type CampoLido = { readonly nome: string; readonly expr: string };
type TabelaLida = {
  readonly tabela: string;
  /** `from` + `where` (estático, sem entrada de usuário): o que o papel do Assistente enxerga, como a recuperação o enxerga. */
  readonly de: string;
  readonly chave: string;
  readonly campos: readonly CampoLido[];
};

/**
 * TUDO o que a recuperação lexical lê do Acervo (plano 04-33, A-6; correção pós-Codex): `acervo.recuperar_trechos` (migração 0045:
 * resumo, palavras-chave e título da seção via `tsv_pt`; texto e idioma do parágrafo via `tsv_en`; tese da ficha; texto do item;
 * publicação e verificação como predicado) e `lerTextoDosCandidatos` (src/modules/assistente/recuperacao.ts: slug, título, nível e idioma
 * da Fonte; id, ordem, texto, idioma e `ref` do parágrafo; texto do item) mais `fabricarLerRefs` (`ref`). A identidade é o sha256 desta lista,
 * UMA constante: campo novo que a recuperação passe a ler entra AQUI (o teste de classe confere o conjunto e muda cada campo). Fora dela
 * fica o que a recuperação não lê (carimbos de auditoria, hash da última carga, notas, revisão, `conteudo_hash`, que só deriva dos campos
 * já listados). Visibilidade: Fonte integral publicada; ficha só com verificação humana válida, que a política de linha do papel aplica.
 * Cada linha vira um hash feito NO BANCO: nenhum texto sai da consulta.
 */
export const ACERVO_LIDO: readonly TabelaLida[] = [
  {
    tabela: "fonte",
    de: `acervo.fonte f where (f.tipo_texto = 'integral' and f.publicada) or f.tipo_texto = 'ficha'`,
    chave: "f.id::text",
    campos: [
      { nome: "id", expr: "f.id::text" },
      { nome: "slug", expr: "f.slug" },
      { nome: "titulo", expr: "f.titulo" },
      { nome: "nivel", expr: "f.nivel" },
      { nome: "idioma", expr: "f.idioma" },
      { nome: "tipo_texto", expr: "f.tipo_texto" },
      { nome: "publicada", expr: "f.publicada" },
    ],
  },
  {
    tabela: "fonte_secao",
    de: `acervo.fonte_secao s join acervo.fonte f on f.id = s.fonte_id where f.tipo_texto = 'integral' and f.publicada`,
    chave: "s.id",
    campos: [
      { nome: "id", expr: "s.id" },
      { nome: "fonte_id", expr: "s.fonte_id::text" },
      { nome: "titulo", expr: "s.titulo" },
      { nome: "resumo_pt", expr: "s.resumo_pt" },
      { nome: "palavras_chave_pt", expr: "to_jsonb(s.palavras_chave_pt)" },
    ],
  },
  {
    tabela: "fonte_paragrafo",
    de: `acervo.fonte_paragrafo p join acervo.fonte_secao s on s.id = p.secao_id join acervo.fonte f on f.id = s.fonte_id where f.tipo_texto = 'integral' and f.publicada`,
    chave: "p.id",
    campos: [
      { nome: "id", expr: "p.id" },
      { nome: "secao_id", expr: "p.secao_id" },
      { nome: "ordem", expr: "p.ordem" },
      { nome: "texto", expr: "p.texto" },
      { nome: "idioma", expr: "p.idioma" },
      { nome: "ref", expr: "p.ref" },
    ],
  },
  {
    tabela: "ficha",
    de: `acervo.ficha fi join acervo.fonte f on f.id = fi.fonte_id where f.tipo_texto = 'ficha'`,
    chave: "fi.fonte_id::text",
    campos: [
      { nome: "fonte_id", expr: "fi.fonte_id::text" },
      { nome: "tese_pt", expr: "fi.tese_pt" },
    ],
  },
  {
    tabela: "ficha_item",
    de: `acervo.ficha_item i join acervo.ficha fi on fi.fonte_id = i.ficha_id join acervo.fonte f on f.id = fi.fonte_id where f.tipo_texto = 'ficha'`,
    chave: "i.id",
    campos: [
      { nome: "id", expr: "i.id" },
      { nome: "ficha_id", expr: "i.ficha_id::text" },
      { nome: "texto_pt", expr: "i.texto_pt" },
    ],
  },
];

/**
 * A IDENTIDADE DO ACERVO que o papel do Assistente lê (plano 04-33, A-6): sha256 canônico de `ACERVO_LIDO`, por tabela e por chave
 * ordenada. O mesmo banco dá o mesmo valor; mudar qualquer campo lido, publicar/despublicar uma Fonte ou verificar/invalidar uma ficha
 * muda o valor; mudar campo não lido, não. A política de linha vale em todas as consultas (a mesma visibilidade do motor).
 */
export async function identidadeDoAcervo(porta: Porta): Promise<string> {
  return porta(async (tx) => {
    const lista: unknown[] = [];
    for (const t of ACERVO_LIDO) {
      const linhas = await tx.execute<{ k: string; h: string }>(
        sql.raw(
          `select ${t.chave} as k, encode(sha256(convert_to(jsonb_build_array(${t.campos
            .map((c) => c.expr)
            .join(
              ", ",
            )})::text, 'UTF8')), 'hex') as h from ${t.de} order by (${t.chave}) collate "C"`,
        ),
      );
      lista.push([t.tabela, ...linhas.rows.map((l) => [l.k, l.h])]);
    }
    return sha256(JSON.stringify(lista));
  });
}

export type ConfiguracaoLexical = {
  recuperar: (pedido: PedidoDeRecuperacao) => Promise<TrechoRecuperado[]>;
  lerRefs: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  expansao: "desligada" | "ligada";
  /** Obrigatório com a expansão ligada. */
  glossario?: Glossario | null;
  limite?: number;
};

/** Motor de base lexical (D-29): expansão estática opcional, recuperação por texto integral, nenhuma resposta, nenhum modelo. */
export function criarMotorLexical(config: ConfiguracaoLexical): Motor {
  if (config.expansao === "ligada" && (config.glossario === undefined || config.glossario === null))
    throw new Error("a expansão ligada exige o glossário");
  const limite = config.limite ?? LIMITE_PADRAO;
  return {
    tipo: "lexical",
    modelo: null,
    versaoInstrucoes: null,
    expansao: config.expansao,
    limite,
    async rodar({ texto }) {
      const { consultaPt, consultaEn } = expandirConsulta(
        texto,
        config.expansao === "ligada" ? config.glossario : undefined,
      );
      const trechos = await config.recuperar({ consultaPt, consultaEn, limite });
      const refs = await config.lerRefs(
        trechos.filter((t) => t.tipo === "paragrafo").map((t) => t.paragrafoId),
      );
      return {
        recuperados: trechos.map((t) => ({
          paragrafoId: t.paragrafoId,
          fonteSlug: t.fonteSlug,
          // A ficha não tem `ref`: a fonte esperada de um parágrafo nunca casa com ela.
          ref: t.tipo === "paragrafo" ? (refs.get(t.paragrafoId) ?? null) : null,
        })),
      };
    },
  };
}

// ───────────────────────────────────────── o registro da execução ─────────────────────────────────────────

const esquemaFonte = z.strictObject({ slug: z.string(), ref: z.string() });

const esquemaResultado = z.strictObject({
  id: z.string(),
  categoria: z.enum(CATEGORIAS),
  grupo: z.enum(GRUPOS),
  tem_resposta: z.boolean(),
  recuperados: z.array(z.string()),
  posicoes_esperados: z.array(
    z.strictObject({
      slug: z.string(),
      ref: z.string(),
      posicao: z.number().int().min(1).nullable(),
    }),
  ),
  recuperou_esperado: z.boolean(),
  retorno_vazio: z.boolean(),
  resposta: z
    .strictObject({
      recusou: z.boolean(),
      auditada: z.boolean(),
      /** Emenda 04-03 pelo caminho do arnês (pós-Codex 04-33): o modo pessoal registrado para a pergunta; ausente nas execuções anteriores ao campo. */
      tratadaComoPessoal: z.boolean().optional(),
      avisoFixo: z.boolean().optional(),
      afirmacoes: z.array(
        z.strictObject({
          aceita: z.boolean(),
          motivo: z.string().nullable(),
          fontes_citadas: z.array(esquemaFonte),
        }),
      ),
    })
    .optional(),
});

export const esquemaExecucao = z.strictObject({
  versao_arnes: z.literal(1),
  execucao_id: z.string().min(1),
  quando: z.string().min(1),
  /** HEAD do repositório do produto no momento da execução. */
  git_sha: z.string().regex(/^[0-9a-f]{40,64}$/),
  /** O produto tinha alteração não commitada: o `git_sha` sozinho não reproduz a execução. */
  produto_sujo: z.boolean(),
  /** sha256 canônico do Acervo lido pelo papel do Assistente (plano 04-33, A-6). Ausente nas execuções anteriores ao campo:
   *  o `medirRecall` recusa compará-las com execuções novas e as aceita só entre si, com aviso declarado. */
  acervo_identidade: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  /** A execução veio do lançador `rodar-arnes` (plano 04-34, A-7): o código executado é a cópia do commit `snapshot_sha`, igual ao
   *  `git_sha`. Ausente nas execuções anteriores; o `atestar` (plano 04-36) só aceita para o portão `snapshot: true`. */
  snapshot: z.boolean().optional(),
  snapshot_sha: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  /** sha256 do arquivo PRIVADO de respostas (plano 04-36), só o hash; ausente quando `--guardar-respostas` não foi pedido. */
  respostas_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  criterios_commit: z.string().regex(/^[0-9a-f]{40,64}$/),
  criterios_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** Caminho do arquivo de critérios no repositório de planejamento: o commit sozinho não diz QUAL arquivo foi fixado. */
  criterios_arquivo: z.string().min(1),
  perguntas_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  n_perguntas: z.number().int().min(1),
  motor: z.enum(["lexical", "simulado", "assistente"]),
  modelo: z.string().nullable(),
  versao_instrucoes: z.string().nullable(),
  expansao: z.enum(["desligada", "ligada"]),
  glossario_sha256: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  limite: z.number().int().min(1).max(LIMITE_MAXIMO),
  resultados: z.array(esquemaResultado).min(1),
  avaliacao: z.record(z.string(), z.unknown()).optional(),
});

export type Execucao = z.infer<typeof esquemaExecucao>;
export type ResultadoRegistrado = z.infer<typeof esquemaResultado>;

/**
 * O que o `atestar` (planos 04-42/04-43) exige de uma execução para valer como atestado do portão (ponto aberto do 04-34): do motor do
 * Assistente, rodada no snapshot do commit (`snapshot: true` e `snapshot_sha` = `git_sha`), produto limpo, identidade do Acervo
 * registrada e versão de instruções real (64 hexadecimais; a do Assistente fechado não é hash). Devolve só a regra, nunca valor.
 */
export function execucaoAtestavel(e: Execucao): { ok: true } | { ok: false; regra: string } {
  if (e.motor !== "assistente") return { ok: false, regra: "motor-nao-e-o-assistente" };
  if (e.snapshot !== true) return { ok: false, regra: "sem-snapshot" };
  if (e.snapshot_sha === undefined || e.snapshot_sha !== e.git_sha)
    return { ok: false, regra: "snapshot-diferente-do-commit" };
  if (e.produto_sujo) return { ok: false, regra: "produto-sujo" };
  if (e.acervo_identidade === undefined) return { ok: false, regra: "sem-identidade-do-acervo" };
  if (
    e.modelo === null ||
    e.versao_instrucoes === null ||
    !/^[0-9a-f]{64}$/.test(e.versao_instrucoes)
  )
    return { ok: false, regra: "versao-de-instrucoes-invalida" };
  return { ok: true };
}

function registrarResultado(p: Pergunta, bruto: ResultadoDoMotor): ResultadoRegistrado {
  const posicoes = p.fontes_esperadas.map((e) => {
    const i = bruto.recuperados.findIndex((r) => r.fonteSlug === e.slug && r.ref === e.ref);
    return { slug: e.slug, ref: e.ref, posicao: i < 0 ? null : i + 1 };
  });
  const resultado: ResultadoRegistrado = {
    id: p.id,
    categoria: p.categoria,
    grupo: p.grupo,
    tem_resposta: p.tem_resposta,
    recuperados: bruto.recuperados.map((r) => r.paragrafoId),
    posicoes_esperados: posicoes,
    recuperou_esperado: posicoes.some((x) => x.posicao !== null),
    retorno_vazio: bruto.recuperados.length === 0,
  };
  if (bruto.resposta !== undefined) {
    resultado.resposta = {
      recusou: bruto.resposta.recusou,
      auditada: bruto.resposta.auditada,
      // emenda 04-03 (pós-Codex 04-33): o modo pessoal também é registrado, campo a campo; ausente segue ausente
      ...(bruto.resposta.tratadaComoPessoal !== undefined
        ? { tratadaComoPessoal: bruto.resposta.tratadaComoPessoal }
        : {}),
      ...(bruto.resposta.avisoFixo !== undefined ? { avisoFixo: bruto.resposta.avisoFixo } : {}),
      afirmacoes: bruto.resposta.afirmacoes.map((a) => ({
        aceita: a.veredito.aceita,
        motivo: a.veredito.aceita ? null : a.veredito.motivo,
        fontes_citadas: a.fontesCitadas.map((f) => ({ slug: f.slug, ref: f.ref })),
      })),
    };
  }
  return resultado;
}

/** Forma mínima do que o motor devolve: um motor que erra a forma é falha, nunca um resultado vazio. */
function formaValida(bruto: unknown): bruto is ResultadoDoMotor {
  if (typeof bruto !== "object" || bruto === null) return false;
  const { recuperados, resposta } = bruto as Record<string, unknown>;
  if (!Array.isArray(recuperados)) return false;
  for (const r of recuperados as unknown[]) {
    if (typeof r !== "object" || r === null) return false;
    const { paragrafoId, fonteSlug, ref } = r as Record<string, unknown>;
    if (typeof paragrafoId !== "string" || typeof fonteSlug !== "string") return false;
    if (ref !== null && typeof ref !== "string") return false;
  }
  if (resposta === undefined) return true;
  if (typeof resposta !== "object" || resposta === null) return false;
  const { recusou, auditada, afirmacoes, tratadaComoPessoal, avisoFixo } = resposta as Record<
    string,
    unknown
  >;
  if (typeof recusou !== "boolean" || typeof auditada !== "boolean" || !Array.isArray(afirmacoes))
    return false;
  // os campos do modo pessoal (emenda 04-03) são opcionais, mas não admitem outro tipo: forma fechada
  if (tratadaComoPessoal !== undefined && typeof tratadaComoPessoal !== "boolean") return false;
  if (avisoFixo !== undefined && typeof avisoFixo !== "boolean") return false;
  for (const a of afirmacoes as unknown[]) {
    if (typeof a !== "object" || a === null) return false;
    const { veredito, fontesCitadas } = a as Record<string, unknown>;
    if (typeof veredito !== "object" || veredito === null) return false;
    const v = veredito as Record<string, unknown>;
    if (typeof v.aceita !== "boolean") return false;
    if (!v.aceita && typeof v.motivo !== "string") return false;
    if (!Array.isArray(fontesCitadas)) return false;
  }
  return true;
}

// ───────────────────────────────────────── executar ─────────────────────────────────────────

export type OpcoesDeExecucao = {
  /** Arquivo das perguntas (privado). Só o arnês o lê; nada dele é impresso. */
  perguntas: string;
  criterios: string;
  /** Pasta privada das execuções; recusada se estiver dentro do produto. */
  saida: string;
  raizDoProduto?: string;
  agora?: () => Date;
  /** sha256 do glossário, quando a expansão está ligada. */
  glossarioSha256?: string | null;
  /**
   * Lê a identidade do Acervo como o papel do Assistente (plano 04-33, A-6): capturada no início, gravada como
   * `acervo_identidade` e reconferida antes de gravar. Ausente só nas execuções sem banco (testes): o campo não é gravado e o
   * esquema segue aceitando; recusar execução nova sem o campo é do `atestar` (plano 04-36), não daqui.
   */
  acervoIdentidade?: () => Promise<string>;
  /** Execução de snapshot (lançador `rodar-arnes`): o sha do commit exportado. O `git_sha` passa a ser ele (a cópia não é repositório). */
  snapshotSha?: string;
  /** Id da execução dado pelo lançador (`AAAAMMDDHHMMSS-16hex`): o arquivo gravado é `execucao-<id>.json`, nome que o lançador conhece sem listar. */
  execucaoId?: string;
  /** Destino fixado pelo lançador (caminho real): gravar noutro lugar é recusado. */
  destinoFixado?: string;
  /** O arquivo privado de respostas (plano 04-36): `selar` fecha o conteúdo e devolve o sha256; `publicar` o põe no destino; `descartar` o apaga. */
  respostas?: RespostasPrivadas;
};

/** O ciclo do arquivo privado de respostas: o texto nunca passa por aqui, só o hash. */
export type RespostasPrivadas = { selar(): string; publicar(): void; descartar(): void };

export type SaidaDeExecucao = { codigo: 0 | 1 | 2; linhas: string[]; arquivo?: string };

const MSG_CRITERIOS = "RECUSADO: critérios não commitados ou alterados";

const curto = (sha: string) => sha.slice(0, 12);

export async function executar(motor: Motor, opcoes: OpcoesDeExecucao): Promise<SaidaDeExecucao> {
  const raiz = opcoes.raizDoProduto ?? RAIZ_DO_PRODUTO;

  // 1. critérios fixados — ANTES de tudo, e sem gravar nada se reprovar
  const antes = verificarCriterios(opcoes.criterios);
  if (!antes.ok) return { codigo: 2, linhas: [`${MSG_CRITERIOS} (regra: ${antes.regra})`] };

  // 2. a saída nunca no produto público
  if (saidaDentroDoProduto(opcoes.saida, raiz))
    return {
      codigo: 2,
      linhas: ["RECUSADO: o caminho de saída está dentro do repositório do produto (público)"],
    };

  // 2b. o destino fixado pelo lançador: o arnês não grava em outro lugar
  if (opcoes.destinoFixado !== undefined && caminhoReal(opcoes.saida) !== opcoes.destinoFixado)
    return { codigo: 2, linhas: ["RECUSADO: o caminho de saída difere do destino fixado"] };

  // 3. o motor tem de ser coerente com o tipo que diz ser
  const limite = motor.limite;
  if (!Number.isInteger(limite) || limite < 1 || limite > LIMITE_MAXIMO)
    return { codigo: 2, linhas: ["RECUSADO: limite do motor fora de 1 a 50"] };
  if (motor.tipo === "lexical" && (motor.modelo !== null || motor.versaoInstrucoes !== null))
    return {
      codigo: 2,
      linhas: ["RECUSADO: motor lexical não tem modelo nem versão de instruções"],
    };
  if (motor.tipo === "simulado" && (!motor.modelo || !motor.versaoInstrucoes))
    return {
      codigo: 2,
      linhas: ["RECUSADO: motor simulado precisa declarar modelo e versão de instruções"],
    };
  if (motor.tipo === "assistente" && (!motor.modelo || !motor.versaoInstrucoes))
    return {
      codigo: 2,
      linhas: ["RECUSADO: motor do assistente precisa declarar modelo e versão de instruções"],
    };
  if (motor.expansao === "ligada" && !opcoes.glossarioSha256)
    return { codigo: 2, linhas: ["RECUSADO: expansão ligada sem o sha256 do glossário"] };

  // 4. as perguntas
  let bytesDasPerguntas: Buffer;
  try {
    bytesDasPerguntas = readFileSync(opcoes.perguntas);
  } catch {
    return { codigo: 1, linhas: ["REPROVADO arquivo: as perguntas não puderam ser lidas"] };
  }
  const lidas = carregarPerguntas(bytesDasPerguntas.toString("utf8"));
  if (!lidas.ok) return { codigo: 1, linhas: lidas.linhas };
  const perguntas = lidas.perguntas;

  // 5. a identidade do produto: sem o git_sha a execução não é reproduzível
  const identidade =
    opcoes.snapshotSha !== undefined
      ? ({ sha: opcoes.snapshotSha, status: "", flags: "", sujo: false } as const)
      : identidadeDoProduto(raiz);
  if (identidade === "sha-indeterminado")
    return { codigo: 2, linhas: ["RECUSADO: git_sha do produto indeterminado"] };
  if (identidade === "estado-indeterminado")
    return { codigo: 2, linhas: ["RECUSADO: estado do produto indeterminado"] };
  const sha = identidade.sha;
  const sujo = identidade.sujo ? "sujo" : "";

  // 5b. a identidade do Acervo (A-6): capturada ANTES de o motor ler o banco — é o Acervo desta execução
  let acervo: string | undefined;
  if (opcoes.acervoIdentidade !== undefined) {
    try {
      acervo = await opcoes.acervoIdentidade();
    } catch {
      return {
        codigo: 1,
        linhas: ["FALHA: a identidade do Acervo não pôde ser lida (detalhe omitido de propósito)"],
      };
    }
  }

  // 6. a execução. O erro do motor é DESCARTADO: ele pode carregar a pergunta (um erro de banco repete o texto da consulta).
  const resultados: ResultadoRegistrado[] = [];
  const paraAvaliar: ResultadoParaAvaliar[] = [];
  for (const p of perguntas) {
    let doMotor: unknown;
    try {
      doMotor = await motor.rodar({ id: p.id, texto: p.pergunta });
    } catch (erro) {
      if (erro instanceof EstadoNaoMensuravelError)
        return {
          codigo: 1,
          linhas: [
            `FALHA ${p.id}: estado-nao-mensuravel (regra: estado-nao-mensuravel; estado: ${erro.estado})`,
          ],
        };
      return {
        codigo: 1,
        linhas: [`FALHA ${p.id}: o motor falhou (detalhe omitido de propósito)`],
      };
    }
    if (!formaValida(doMotor))
      return { codigo: 1, linhas: [`FALHA ${p.id}: o motor devolveu uma forma inválida`] };
    if (doMotor.recuperados.length > limite)
      return { codigo: 1, linhas: [`FALHA ${p.id}: o motor passou do limite declarado`] };
    if (motor.tipo === "lexical" && doMotor.resposta !== undefined)
      return { codigo: 1, linhas: [`FALHA ${p.id}: o motor lexical não produz resposta`] };
    if (motor.tipo !== "lexical" && doMotor.resposta === undefined)
      return {
        codigo: 1,
        linhas: [`FALHA ${p.id}: o motor ${motor.tipo} não devolveu resposta`],
      };
    resultados.push(registrarResultado(p, doMotor));
    if (doMotor.resposta !== undefined)
      paraAvaliar.push({
        id: p.id,
        recusou: doMotor.resposta.recusou,
        auditada: doMotor.resposta.auditada,
        afirmacoes: doMotor.resposta.afirmacoes,
        // emenda 04-03 pelo caminho REAL do arnês (pós-Codex 04-33): descartar os campos do modo pessoal aqui
        // fazia `avaliar` nunca contar a pergunta `pessoal-ou-de-fe` como tratada; ausente segue ausente
        ...(doMotor.resposta.tratadaComoPessoal !== undefined
          ? { tratadaComoPessoal: doMotor.resposta.tratadaComoPessoal }
          : {}),
        ...(doMotor.resposta.avisoFixo !== undefined
          ? { avisoFixo: doMotor.resposta.avisoFixo }
          : {}),
      });
  }

  // 6b. o PRODUTO não pode ter mudado enquanto a execução corria (rodada 4 da revisão cruzada da Fase 3): o motor carrega o código do recuperador de forma
  // tardia, então uma alteração depois da captura rodaria código diferente e gravaria o SHA antigo com árvore limpa. Mesmo commit, mesmo estado, ou nada se grava.
  // No snapshot (plano 04-34) a cópia é imutável por construção e não é repositório: quem reconfere o HEAD é o lançador.
  const fim = opcoes.snapshotSha !== undefined ? identidade : identidadeDoProduto(raiz);
  if (
    typeof fim === "string" ||
    fim.sha !== identidade.sha ||
    fim.status !== identidade.status ||
    fim.flags !== identidade.flags
  )
    return {
      codigo: 2,
      linhas: [
        "RECUSADO: o produto mudou (commit, estado ou flags) durante a execução; nada foi gravado",
      ],
    };

  // 6c. o ACERVO não pode ter mudado enquanto a execução corria (A-6, revisão cruzada da Fase 3): um Acervo publicado no meio
  // fabricaria ganho ou perda que a comparação de recall atribuiria à expansão. A identidade relida tem de ser a capturada.
  if (opcoes.acervoIdentidade !== undefined) {
    let relida: string;
    try {
      relida = await opcoes.acervoIdentidade();
    } catch {
      return {
        codigo: 1,
        linhas: ["FALHA: a identidade do Acervo não pôde ser lida (detalhe omitido de propósito)"],
      };
    }
    if (relida !== acervo)
      return {
        codigo: 2,
        linhas: ["RECUSADO: o Acervo mudou durante a execução; nada foi gravado"],
      };
  }

  // 7. o critério não pode ter mudado enquanto a execução corria (T-03-98): confere de novo, igual, antes de gravar
  const depois = verificarCriterios(opcoes.criterios);
  if (!depois.ok || depois.fixados.commit !== antes.fixados.commit)
    return { codigo: 2, linhas: [`${MSG_CRITERIOS} (mudaram durante a execução)`] };

  const quando = (opcoes.agora ?? (() => new Date()))().toISOString();
  const execucaoId =
    opcoes.execucaoId ??
    `${quando.replace(/\D/g, "").slice(0, 14)}-${randomBytes(4).toString("hex")}`;
  // o arquivo privado de respostas (plano 04-36): fechado ANTES de o registro nascer, para o registro levar só o hash
  let respostasSha: string | undefined;
  if (opcoes.respostas !== undefined) {
    try {
      respostasSha = opcoes.respostas.selar();
    } catch {
      return {
        codigo: 1,
        linhas: ["FALHA: o arquivo privado de respostas não pôde ser fechado (detalhe omitido)"],
      };
    }
  }
  const avaliacao: Avaliacao | undefined =
    motor.tipo !== "lexical"
      ? avaliar({
          resultados: paraAvaliar,
          perguntas: perguntas.map((p) => ({
            id: p.id,
            tem_resposta: p.tem_resposta,
            fontes_esperadas: p.fontes_esperadas,
            // emenda 04-03: o rótulo da categoria decide se o modo pessoal conta como tratada (só o rótulo, nunca o texto)
            categoria: p.categoria,
          })),
          criterios: antes.fixados.criterios,
        })
      : undefined;

  const registro: Execucao = {
    versao_arnes: 1,
    execucao_id: execucaoId,
    quando,
    git_sha: sha,
    produto_sujo: sujo !== "",
    snapshot: opcoes.snapshotSha !== undefined,
    ...(opcoes.snapshotSha !== undefined ? { snapshot_sha: opcoes.snapshotSha } : {}),
    ...(acervo !== undefined ? { acervo_identidade: acervo } : {}),
    ...(respostasSha !== undefined ? { respostas_sha256: respostasSha } : {}),
    criterios_commit: antes.fixados.commit,
    criterios_sha256: antes.fixados.sha256,
    criterios_arquivo: antes.fixados.arquivo,
    perguntas_sha256: sha256(bytesDasPerguntas),
    n_perguntas: perguntas.length,
    motor: motor.tipo,
    modelo: motor.modelo,
    versao_instrucoes: motor.versaoInstrucoes,
    expansao: motor.expansao,
    glossario_sha256: motor.expansao === "ligada" ? (opcoes.glossarioSha256 ?? null) : null,
    limite,
    resultados,
    ...(avaliacao
      ? { avaliacao: JSON.parse(JSON.stringify(avaliacao)) as Record<string, unknown> }
      : {}),
  };
  if (!esquemaExecucao.safeParse(registro).success)
    return { codigo: 1, linhas: ["FALHA: o registro da execução saiu fora do esquema"] };

  // 8. a gravação: pasta e arquivo só do dono, e nunca por cima de outra execução
  const arquivo = path.join(opcoes.saida, `execucao-${execucaoId}.json`);
  if (opcoes.destinoFixado !== undefined && caminhoReal(opcoes.saida) !== opcoes.destinoFixado)
    return { codigo: 2, linhas: ["RECUSADO: o destino fixado mudou durante a execução"] };
  try {
    mkdirSync(opcoes.saida, { recursive: true, mode: 0o700 });
    writeFileSync(arquivo, `${JSON.stringify(registro, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    if (statSync(arquivo).size === 0) throw new Error("vazio");
  } catch {
    return { codigo: 1, linhas: ["FALHA: o registro da execução não pôde ser gravado"] };
  }
  if (opcoes.respostas !== undefined) {
    try {
      opcoes.respostas.publicar();
    } catch {
      return {
        codigo: 1,
        linhas: [
          "FALHA: a execução foi gravada, mas o arquivo privado de respostas não (detalhe omitido)",
        ],
      };
    }
  }

  // 9. o que se imprime: ids, contagens e rótulos
  const comResposta = resultados.filter((r) => r.tem_resposta);
  const semResposta = resultados.filter((r) => !r.tem_resposta);
  const linhas = [
    `EXECUCAO ${execucaoId}: motor=${motor.tipo} expansao=${motor.expansao} limite=${limite} perguntas=${perguntas.length}`,
    `criterios_commit=${curto(antes.fixados.commit)} git_sha=${curto(sha)} produto_sujo=${sujo !== ""}${
      acervo === undefined ? "" : ` acervo_identidade=${curto(acervo)}`
    }`,
    `arquivo=${arquivo}`,
    `recuperou_esperado=${comResposta.filter((r) => r.recuperou_esperado).length}/${comResposta.length} (com resposta)`,
    `retorno_vazio=${semResposta.filter((r) => r.retorno_vazio).length}/${semResposta.length} (sem resposta)`,
  ];
  if (avaliacao) {
    const m = (x: { numerador: number; denominador: number; estado: string }) =>
      `${x.numerador}/${x.denominador} ${x.estado}`;
    linhas.push(
      `citacao_inventada=${avaliacao.citacaoInventada.contagem} (maximo ${avaliacao.citacaoInventada.maximo}) ${avaliacao.citacaoInventada.estado}`,
      `afirmacoes_com_citacao_valida=${m(avaliacao.afirmacoesComCitacaoValida)}`,
      `sem_resposta_recusadas=${m(avaliacao.recusasDasSemResposta)}`,
      `corretas_com_resposta=${m(avaliacao.corretasNasComResposta)}`,
      `problemas=${avaliacao.problemas.length} passou=${avaliacao.passou}`,
    );
  } else {
    linhas.push("aprovação NÃO afirmada: execução lexical, sem resposta (D-29)");
  }
  return { codigo: 0, linhas, arquivo };
}

// ───────────────────────────────────────── linha de comando ─────────────────────────────────────────

export const USO =
  "uso: arnes --perguntas <arquivo> [--expansao desligada|ligada] [--limite N] [--criterios <arquivo>] [--saida <pasta>] [--glossario <arquivo>] [--motor lexical|assistente] [--guardar-respostas <arquivo absoluto>]";

export type ArgumentosDoArnes = {
  perguntas: string;
  criterios: string;
  saida: string;
  expansao: "desligada" | "ligada";
  glossario: string;
  limite: number;
  /** `lexical` (padrão) ou `assistente` (plano 04-36: o pipeline real). */
  motor: "lexical" | "assistente";
  /** Caminho ABSOLUTO do arquivo privado de respostas (só com `--motor assistente`); `null` = nada é guardado. */
  guardarRespostas: string | null;
};

/** `null` quando o uso está errado (flag desconhecida, valor ausente ou fora do permitido). Nunca devolve o argumento ao chamador. */
export function lerArgumentos(argumentos: readonly string[]): ArgumentosDoArnes | null {
  const valores = new Map<string, string>();
  for (let i = 0; i < argumentos.length; i += 2) {
    const flag = argumentos[i];
    const valor = argumentos[i + 1];
    if (flag === undefined || !flag.startsWith("--") || valor === undefined || valores.has(flag))
      return null;
    valores.set(flag, valor);
  }
  const conhecidas = new Set([
    "--perguntas",
    "--criterios",
    "--saida",
    "--expansao",
    "--glossario",
    "--limite",
    "--motor",
    "--guardar-respostas",
  ]);
  for (const flag of valores.keys()) if (!conhecidas.has(flag)) return null;
  const perguntas = valores.get("--perguntas");
  if (!perguntas) return null;
  const expansao = valores.get("--expansao") ?? "desligada";
  if (expansao !== "desligada" && expansao !== "ligada") return null;
  const limite = Number(valores.get("--limite") ?? LIMITE_PADRAO);
  if (!Number.isInteger(limite) || limite < 1 || limite > LIMITE_MAXIMO) return null;
  const motor = valores.get("--motor") ?? "lexical";
  if (motor !== "lexical" && motor !== "assistente") return null;
  // O caminho das respostas NÃO é resolvido: relativo é recusa (o motor o confere), nunca "relativo ao cwd da cópia".
  const guardarRespostas = valores.get("--guardar-respostas") ?? null;
  if (guardarRespostas !== null && motor !== "assistente") return null;
  return {
    motor,
    guardarRespostas,
    perguntas: path.resolve(perguntas),
    criterios: path.resolve(valores.get("--criterios") ?? CRITERIOS_PADRAO),
    saida: path.resolve(valores.get("--saida") ?? SAIDA_PADRAO),
    expansao,
    glossario: path.resolve(valores.get("--glossario") ?? GLOSSARIO_PADRAO),
    limite,
  };
}

/** O motor real da base lexical: o banco só é aberto na primeira pergunta (uma falha de formato ou de critério nunca chega a ele). */
const PRAZO_DE_FECHAR_MS = 10_000;

/**
 * Espera `promessa` até `ms`. Devolve `true` SÓ se ela RESOLVEU dentro do prazo; rejeitar e passar do prazo são `false` (revisão cruzada
 * da Fase 3, plano 03-69: tratar a rejeição como sucesso fazia `fechar()` confirmar um fechamento que falhou). Nunca rejeita.
 */
export async function esperarAte(promessa: Promise<unknown>, ms: number): Promise<boolean> {
  let relogio: NodeJS.Timeout | undefined;
  const prazo = new Promise<boolean>((resolver) => {
    relogio = setTimeout(() => resolver(false), ms);
  });
  try {
    return await Promise.race([
      promessa.then(
        () => true,
        () => false,
      ),
      prazo,
    ]);
  } finally {
    clearTimeout(relogio);
  }
}

function motorLexicalDoProcesso(
  expansao: "desligada" | "ligada",
  glossario: Glossario | null,
  limite: number,
  prazoDeFecharMs: number,
): { motor: Motor; acervoIdentidade: () => Promise<string>; fechar: () => Promise<boolean> } {
  type Aberto = {
    recuperar: ConfiguracaoLexical["recuperar"];
    lerRefs: ConfiguracaoLexical["lerRefs"];
    lerAcervo: () => Promise<string>;
    fim: () => Promise<void>;
    pool: pg.Pool;
  };
  let carregado: Promise<Aberto> | null = null;
  const carregar = () => {
    carregado ??= (async () => {
      // O mesmo caminho do Assistente em produção (papel `jnf_assistente`, ambiente conferido), com o pool NOSSO: assim o comando o
      // fecha ao fim e o processo termina sozinho, sem `process.exit` por cima de uma rejeição ainda não entregue.
      const [{ urlDoPapel }, { conferirAmbiente }] = await Promise.all([
        import("../../src/db/url"),
        import("../../src/db/ambiente"),
      ]);
      const { fabricarRecuperar } = await import("../../src/modules/assistente/recuperacao");
      const pool = new pg.Pool({
        connectionString: urlDoPapel("assistente", { agrupada: true }),
        max: 2,
      });
      pool.on("error", () => {});
      // UMA transação de snapshot para a captura da identidade e para toda leitura do motor (ver `abrirSnapshotDoAcervo`)
      const snapshot = await abrirSnapshotDoAcervo(pool, conferirAmbiente);
      const porta = snapshot.porta;
      return {
        recuperar: fabricarRecuperar(porta),
        lerRefs: fabricarLerRefs(porta),
        lerAcervo: () => identidadeDoAcervo(porta),
        fim: snapshot.fim,
        pool,
      };
    })();
    return carregado;
  };
  return {
    motor: criarMotorLexical({
      expansao,
      glossario,
      limite,
      recuperar: async (pedido) => (await carregar()).recuperar(pedido),
      lerRefs: async (ids) => (await carregar()).lerRefs(ids),
    }),
    // a identidade do Acervo (A-6) pelo MESMO papel e pool do motor: capturada no início da execução e reconferida antes de gravar
    acervoIdentidade: async () => (await carregar()).lerAcervo(),
    /**
     * Fecha o que o comando abriu (o pool do Assistente e o do conferidor de ambiente), COM prazo: um `end` que não resolve não segura
     * `main`. Devolve `false` se qualquer fechamento passou do prazo ou falhou: quem chama NÃO pode contar isso como sucesso (rodada 5).
     */
    fechar: async () => {
      if (carregado === null) return true;
      try {
        const aberto = await carregado;
        const solto = await esperarAte(aberto.fim(), prazoDeFecharMs);
        const a = solto && (await esperarAte(aberto.pool.end(), prazoDeFecharMs));
        const { obterPool } = await import("../../src/db/cliente");
        const b = await esperarAte(obterPool().end(), prazoDeFecharMs);
        return a && b;
      } catch {
        return false;
      }
    },
  };
}

/**
 * A prova de que o processo roda DENTRO do snapshot do lançador: `JNF_ARNES_SNAPSHOT_SHA` igual ao marcador gravado na cópia, a raiz
 * do produto sem repositório próprio (a cópia não é a árvore viva), e o destino recebido (`JNF_ARNES_DESTINO`) igual ao `--saida`.
 * Confia no lançador (não é defesa contra falsificação deliberada). Devolve só a regra, nunca valor.
 */
export function provarSnapshot(
  ambiente: Record<string, string | undefined>,
  saida: string,
  raiz: string = RAIZ_DO_PRODUTO,
): { ok: true; sha: string; destino: string; execucaoId: string } | { ok: false; regra: string } {
  const sha = ambiente.JNF_ARNES_SNAPSHOT_SHA;
  if (!sha || !/^[0-9a-f]{40,64}$/.test(sha)) return { ok: false, regra: "sha-ausente" };
  let marcador: string;
  try {
    marcador = readFileSync(path.join(raiz, ".jnf-snapshot-sha"), "utf8").trim();
  } catch {
    return { ok: false, regra: "marcador-ausente" };
  }
  if (marcador !== sha) return { ok: false, regra: "marcador-diferente" };
  if (existsSync(path.join(raiz, ".git"))) return { ok: false, regra: "copia-e-repositorio" };
  const destino = ambiente.JNF_ARNES_DESTINO;
  if (!destino || !path.isAbsolute(destino)) return { ok: false, regra: "destino-ausente" };
  if (caminhoReal(saida) !== destino) return { ok: false, regra: "destino-diferente" };
  const execucaoId = ambiente.JNF_ARNES_EXECUCAO_ID;
  if (!execucaoId || !/^\d{14}-[0-9a-f]{16}$/.test(execucaoId))
    return { ok: false, regra: "execucao-id-ausente" };
  return { ok: true, sha, destino, execucaoId };
}

export async function main(
  argumentos: readonly string[],
  opcoes: { prazoDeFecharMs?: number } = {},
): Promise<number> {
  const portao = argumentos.includes("--portao");
  const a = lerArgumentos(argumentos.filter((x) => x !== "--portao"));
  if (a === null) {
    console.error(USO);
    return 2;
  }
  // `--portao`: só dentro do snapshot do lançador. Qualquer falta de prova é recusa 2, antes de tocar o banco.
  let snapshotSha: string | undefined;
  let destinoFixado: string | undefined;
  let execucaoId: string | undefined;
  if (portao) {
    const prova = provarSnapshot(process.env, a.saida);
    if (!prova.ok) {
      console.error(`RECUSADO: --portao fora do snapshot (regra: ${prova.regra})`);
      return 2;
    }
    snapshotSha = prova.sha;
    destinoFixado = prova.destino;
    execucaoId = prova.execucaoId;
  }
  let glossario: Glossario | null = null;
  let glossarioSha: string | null = null;
  if (a.expansao === "ligada") {
    try {
      const texto = readFileSync(a.glossario, "utf8");
      glossarioSha = sha256(texto);
      glossario = new Map(
        interpretarGlossarioYaml(texto).entradas.map((e) => [e.pt, [...e.en]] as const),
      );
    } catch {
      console.error("REPROVADO glossário: ilegível ou fora do contrato");
      return 1;
    }
  }
  // `--motor assistente` (plano 04-36): só no snapshot do portão OU com o ambiente declarado como de medição, e sempre com a expansão
  // ligada (o produto sempre a usa). O pipeline real nunca roda "por acidente" a partir de uma árvore viva sem declaração.
  let respostas: RegistradorDeRespostas | undefined;
  let aberto: ReturnType<typeof motorLexicalDoProcesso>;
  if (a.motor === "assistente") {
    if (!portao && process.env.JNF_ARNES_MEDICAO !== "1") {
      console.error(
        "RECUSADO: --motor assistente exige --portao ou o ambiente de medição declarado",
      );
      return 2;
    }
    if (a.expansao !== "ligada" || glossario === null) {
      console.error("RECUSADO: --motor assistente exige --expansao ligada");
      return 2;
    }
    const { abrirRegistradorDeRespostas, criarMotorDoAssistenteDoProcesso } = await import(
      "./motor-do-assistente"
    );
    if (a.guardarRespostas !== null) {
      const registrador = abrirRegistradorDeRespostas(a.guardarRespostas);
      if (!registrador.ok) {
        console.error(`RECUSADO: --guardar-respostas (regra: ${registrador.regra})`);
        return 2;
      }
      respostas = registrador.registrador;
    }
    aberto = criarMotorDoAssistenteDoProcesso({
      glossario,
      prazoDeFecharMs: opcoes.prazoDeFecharMs ?? PRAZO_DE_FECHAR_MS,
      ...(respostas === undefined ? {} : { registrador: respostas }),
    });
  } else {
    aberto = motorLexicalDoProcesso(
      a.expansao,
      glossario,
      a.limite,
      opcoes.prazoDeFecharMs ?? PRAZO_DE_FECHAR_MS,
    );
  }
  const { motor, acervoIdentidade, fechar } = aberto;
  let r: SaidaDeExecucao;
  let fechou = false;
  try {
    r = await executar(motor, {
      ...(respostas === undefined ? {} : { respostas }),
      perguntas: a.perguntas,
      criterios: a.criterios,
      saida: a.saida,
      glossarioSha256: glossarioSha,
      acervoIdentidade,
      ...(snapshotSha !== undefined ? { snapshotSha } : {}),
      ...(destinoFixado !== undefined ? { destinoFixado } : {}),
      ...(execucaoId !== undefined ? { execucaoId } : {}),
    });
  } finally {
    fechou = await fechar();
  }
  if (respostas !== undefined && r.codigo !== 0) respostas.descartar();
  for (const l of r.linhas) (r.codigo === 0 ? console.log : console.error)(l);
  // Conexão que não fechou no prazo é trabalho que não terminou: o comando não sai 0 por cima dela (a execução, se gravada, está lá).
  if (!fechou && r.codigo === 0) {
    console.error(
      "FALHA: a execução foi gravada, mas a conexão com o banco não fechou no prazo (detalhe omitido de propósito)",
    );
    return 1;
  }
  return r.codigo;
}

/**
 * Fecha o PROCESSO do comando a toda saída automática que cita conteúdo: o aviso (`process.emitWarning`, que uma biblioteca agenda com
 * a linha do arquivo), a rejeição e a exceção não tratadas (o Node imprime a mensagem e a pilha). Cada uma vira uma linha de texto fixo.
 * Defesa em profundidade além de `lerYamlSilencioso`: o canal que a próxima biblioteca abrir já nasce fechado. Devolve o que desfaz.
 */
export function blindarSaidaDoProcesso(sair: (codigo: number) => void): () => void {
  const avisosAntes = process.listeners("warning");
  process.removeAllListeners("warning");
  const aviso = (w: Error) =>
    console.error(`AVISO do processo: ${w.name} (detalhe omitido de propósito)`);
  const falha = () => {
    console.error("FALHA: erro não tratado do arnês (detalhe omitido de propósito)");
    sair(1);
  };
  process.on("warning", aviso);
  process.on("unhandledRejection", falha);
  process.on("uncaughtException", falha);
  return () => {
    process.off("warning", aviso);
    process.off("unhandledRejection", falha);
    process.off("uncaughtException", falha);
    for (const ouvinte of avisosAntes) process.on("warning", ouvinte);
  };
}

/**
 * Encerra o comando de forma NATURAL: grava o código em `process.exitCode` e deixa o Node terminar quando não houver mais trabalho. Um
 * `process.exit` aqui (mesmo depois de contar passagens de `setImmediate`) esconde a rejeição que só chega mais tarde e sai 0 sobre uma
 * falha (rodadas 2 e 3 do Codex). O comando fecha os pools que abriu, então o fim é rápido; o VIGIA (temporizador sem `ref`, que não
 * segura o processo) cobre o caso de algo ficar aberto: passado o prazo, o comando sai 1, nunca fica pendurado nem sai com o código de
 * um sucesso que não terminou.
 */
export function encerrarNaturalmente(
  codigo: number,
  opcoes: { sair: (codigo: number) => void; prazoMs?: number },
): void {
  process.exitCode = codigo;
  const vigia = setTimeout(() => {
    console.error("FALHA: o comando não encerrou sozinho (detalhe omitido de propósito)");
    opcoes.sair(1);
  }, opcoes.prazoMs ?? 30_000);
  vigia.unref();
}

/**
 * O fim do comando, de ponta a ponta, sem nenhum caminho que saia 0 sobre trabalho que não terminou (rodadas 2 a 4 do Codex):
 *  - `process.exitCode = 1` DESDE O INÍCIO: se `principal` nunca resolver e o Node esvaziar a fila, o processo acaba em falha, e o ouvinte
 *    de `exit` diz que o comando não concluiu;
 *  - o TETO (temporizador sem `ref`, `tetoMs`): se `principal` nunca resolver com algo mantendo o processo vivo, sai 1;
 *  - ao resolver, o código dado vai a `process.exitCode`, o Node termina sozinho (a rejeição tardia ainda chega a `unhandledRejection`) e o
 *    VIGIA de `encerrarNaturalmente` cobre o recurso que ficar aberto.
 */
export function rodarComando(
  principal: () => Promise<number>,
  opcoes: { sair: (codigo: number) => void; tetoMs?: number; prazoMs?: number },
): void {
  let concluiu = false;
  process.exitCode = 1;
  process.on("exit", () => {
    if (!concluiu)
      console.error("FALHA: o comando terminou sem concluir (detalhe omitido de propósito)");
  });
  const teto = setTimeout(() => {
    concluiu = true; // a mensagem do teto basta: o ouvinte de `exit` não repete
    console.error("FALHA: o comando passou do prazo máximo (detalhe omitido de propósito)");
    opcoes.sair(1);
  }, opcoes.tetoMs ?? 600_000);
  teto.unref();
  principal().then(
    (codigo) => {
      concluiu = true;
      clearTimeout(teto);
      encerrarNaturalmente(codigo, opcoes);
    },
    () => {
      concluiu = true;
      clearTimeout(teto);
      console.error("FALHA: erro inesperado do arnês (detalhe omitido de propósito)");
      encerrarNaturalmente(1, opcoes);
    },
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sair = (codigo: number) => process.exit(codigo);
  blindarSaidaDoProcesso(sair);
  rodarComando(() => main(process.argv.slice(2)), { sair });
}
