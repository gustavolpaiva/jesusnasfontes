// Motor do arnês sobre o pipeline REAL do Assistente (plano 04-36, ASST-13, D-29: "o arnês só pluga o motor e entrega os resultados").
//
// Cada pergunta do gabarito percorre `perguntarDeMedicao` (crise, recuperação híbrida, roteador, analisador, validador com verificador),
// o MESMO orquestrador da produção com a identidade de medição, e vira um `RespostaDoMotor`: `recusou`, `tratadaComoPessoal`, `avisoFixo`,
// o veredito de cada afirmação e as Fontes citadas (slug e `ref`, lidos do banco por id). O resultado do motor NÃO leva texto de pergunta
// nem de resposta: só ids, vereditos e contagens (Pitfall 14, T-04-105).
//
// TEXTO DE RESPOSTA É DADO DE GABARITO PRIVADO (D-28): nunca entra no produto, nunca vai a log, a erro nem ao registro da execução. A
// ÚNICA exceção é o arquivo privado de respostas (`--guardar-respostas`), insumo da auditoria por outra família de modelo (plano 04-43):
// fora do repositório, modo 0600, criado só quando pedido e nunca citado em saída (só o sha256 vai ao registro). Este módulo não abre o
// gabarito nem o lê: o texto da pergunta entra em `rodar` e sai só pelo orquestrador.
//
// Estado que não mede nada (crise, desligado, cota do Estudante, ocupado, indisponível, consentimento) PARA a execução com a regra
// `estado-nao-mensuravel` (`EstadoNaoMensuravelError`): nunca conta como recusa.
//
// Decisão declarada sobre `sem_fonte`: o Estudante vê recusa, mas o validador pode ter reprovado afirmações (inclusive citação inventada,
// que o critério conta POR VEREDITO em toda afirmação). Para não perder essa contagem, `recusou` só é verdadeiro quando NENHUMA afirmação
// chegou ao validador; se chegaram e todas foram reprovadas, o resultado leva os vereditos e `recusou: false`. Efeito conservador: nunca
// cria uma recusa nem esconde uma invenção; pode subestimar a métrica de recusa (e `avaliar` acusa `resposta-incoerente` se um dia as
// duas coisas coexistirem).

import { createHash, randomBytes } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";
import pg from "pg";
import type { Tx } from "../../src/db/com-assistente";
import type { Glossario } from "../../src/modules/assistente/expansao";
import { LIMITE_DE_TRECHOS_RECUPERADOS } from "../../src/modules/assistente/orquestrador";
import {
  montarPerguntarDeMedicaoDoProcesso,
  type PerguntarDeMedicao,
} from "../../src/modules/assistente/perguntar-de-medicao";
import {
  abrirSnapshotDoAcervo,
  EstadoNaoMensuravelError,
  esperarAte,
  fabricarLerRefs,
  identidadeDoAcervo,
  type Motor,
  RAIZ_DO_PRODUTO,
  type RespostaDoMotor,
  type RespostasPrivadas,
  saidaDentroDoProduto,
} from "./arnes";

// ───────────────────────────────────────── o arquivo privado de respostas ─────────────────────────────────────────

/** Uma linha por pergunta respondida: o texto exibido das afirmações e o das Citações. Recusa e pessoal sem afirmação: só id e estado. */
export type LinhaDeResposta = {
  id: string;
  estado: string;
  afirmacoes?: { texto: string; citacoes: { n: number; paragrafoId: string; texto: string }[] }[];
};

export type RegistradorDeRespostas = RespostasPrivadas & {
  registrar(linha: LinhaDeResposta): void;
};

const CABECALHO = {
  tipo: "cabecalho",
  aviso:
    "DADO DE GABARITO PRIVADO (D-28): texto de resposta do Assistente a pergunta de gabarito. Nunca entra no produto, em log ou em erro.",
} as const;

const sha256 = (dado: Buffer) => createHash("sha256").update(dado).digest("hex");

/** Todo componente EXISTENTE do caminho tem de ser real: elo simbólico em qualquer ponto é recusa (leva o texto para onde o elo apontar). */
function temElo(absoluto: string): boolean {
  const partes = absoluto.split(path.sep).filter((p) => p !== "");
  let atual: string = path.sep;
  for (const parte of partes) {
    atual = path.join(atual, parte);
    try {
      if (lstatSync(atual).isSymbolicLink()) return true;
    } catch {
      return false; // o resto ainda não existe: nada a seguir
    }
  }
  return false;
}

/** Algum ancestral é um repositório git (pasta ou arquivo `.git`): o texto do gabarito não vai para dentro de repositório algum. */
function dentroDeRepositorio(absoluto: string): boolean {
  let pasta = path.dirname(absoluto);
  for (;;) {
    if (existsSync(path.join(pasta, ".git"))) return true;
    const pai = path.dirname(pasta);
    if (pai === pasta) return false;
    pasta = pai;
  }
}

/**
 * Abre o arquivo parcial (`wx`, modo 0600) ao lado do destino. Recusa (regra fixa, nunca o caminho): relativo, com `..`, existente, com
 * elo simbólico, dentro do produto (público) ou de qualquer repositório git. Nada é gravado no destino até `publicar`.
 */
export function abrirRegistradorDeRespostas(
  caminho: string,
  raizDoProduto: string = RAIZ_DO_PRODUTO,
): { ok: true; registrador: RegistradorDeRespostas } | { ok: false; regra: string } {
  if (!path.isAbsolute(caminho)) return { ok: false, regra: "caminho-relativo" };
  if (caminho.split(/[\\/]/u).includes(".."))
    return { ok: false, regra: "caminho-com-ponto-ponto" };
  const destino = path.resolve(caminho);
  try {
    lstatSync(destino);
    return { ok: false, regra: "arquivo-existente" };
  } catch {
    // ausente: é o esperado
  }
  if (temElo(destino)) return { ok: false, regra: "elo-simbolico" };
  if (
    saidaDentroDoProduto(destino, raizDoProduto) ||
    saidaDentroDoProduto(destino, RAIZ_DO_PRODUTO)
  )
    return { ok: false, regra: "dentro-do-produto" };
  if (dentroDeRepositorio(destino)) return { ok: false, regra: "dentro-de-repositorio" };
  const parcial = `${destino}.${randomBytes(6).toString("hex")}.parcial`;
  try {
    mkdirSync(path.dirname(destino), { recursive: true, mode: 0o700 });
    if (temElo(path.dirname(destino))) return { ok: false, regra: "elo-simbolico" };
    closeSync(openSync(parcial, "wx", 0o600));
    appendFileSync(parcial, `${JSON.stringify(CABECALHO)}\n`);
  } catch {
    return { ok: false, regra: "nao-gravavel" };
  }
  let selado: string | null = null;
  return {
    ok: true,
    registrador: {
      registrar(linha) {
        if (selado !== null) throw new Error("respostas seladas");
        appendFileSync(parcial, `${JSON.stringify(linha)}\n`);
      },
      selar() {
        selado ??= sha256(readFileSync(parcial));
        return selado;
      },
      publicar() {
        if (selado === null) throw new Error("respostas nao seladas");
        // `link` falha se o destino passou a existir: nunca sobrescreve
        linkSync(parcial, destino);
        unlinkSync(parcial);
        chmodSync(destino, 0o600);
      },
      descartar() {
        rmSync(parcial, { force: true });
      },
    },
  };
}

// ───────────────────────────────────────── o motor ─────────────────────────────────────────

export type ConfiguracaoDoMotorDoAssistente = {
  perguntar: PerguntarDeMedicao;
  lerRefs: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  modelo: string;
  versaoInstrucoes: string;
  expansao?: "desligada" | "ligada";
  registrador?: Pick<RegistradorDeRespostas, "registrar">;
  /** A resposta consta na amostra auditada por outro fornecedor (plano 04-43). Ausente: nenhuma consta. */
  auditada?: (id: string) => boolean;
};

const NAO_MENSURAVEIS: ReadonlySet<string> = new Set([
  "crise",
  "desligado",
  "cota_do_estudante",
  "ocupado",
  "indisponivel",
  "consentimento",
]);

export function criarMotorDoAssistente(config: ConfiguracaoDoMotorDoAssistente): Motor {
  return {
    tipo: "assistente",
    modelo: config.modelo,
    versaoInstrucoes: config.versaoInstrucoes,
    expansao: config.expansao ?? "ligada",
    limite: LIMITE_DE_TRECHOS_RECUPERADOS,
    async rodar({ id, texto }) {
      const { resposta, meta } = await config.perguntar({ pergunta: texto });
      if (NAO_MENSURAVEIS.has(resposta.estado)) throw new EstadoNaoMensuravelError(resposta.estado);
      const medicao = meta.medicao;
      // medição ausente é erro de configuração (a composição de medição sempre a liga): falha, nunca resultado vazio
      if (medicao === undefined) throw new Error("medicao ausente");
      const refs = await config.lerRefs(
        medicao.recuperados.filter((r) => r.tipo === "paragrafo").map((r) => r.paragrafoId),
      );
      const recuperados = medicao.recuperados.map((r) => ({
        paragrafoId: r.paragrafoId,
        fonteSlug: r.fonteSlug,
        ref: r.tipo === "paragrafo" ? (refs.get(r.paragrafoId) ?? null) : null,
      }));
      const porN = new Map(medicao.recuperados.map((r, i) => [r.n, i] as const));
      const afirmacoes: RespostaDoMotor["afirmacoes"] = medicao.afirmacoes.map(({ veredito }) => {
        if (!veredito.aceita) return { veredito, fontesCitadas: [] };
        const citadas = new Map<string, { slug: string; ref: string }>();
        for (const n of veredito.trechosUsados) {
          const i = porN.get(n);
          if (i === undefined) throw new Error("trecho citado fora dos recuperados");
          const r = recuperados[i];
          if (r?.ref != null)
            citadas.set(`${r.fonteSlug}\u0000${r.ref}`, { slug: r.fonteSlug, ref: r.ref });
        }
        return { veredito, fontesCitadas: [...citadas.values()] };
      });
      const pessoal = resposta.estado === "pessoal";
      const respostaDoMotor: RespostaDoMotor = {
        recusou: resposta.estado === "sem_fonte" && afirmacoes.length === 0,
        auditada: config.auditada?.(id) ?? false,
        afirmacoes,
        tratadaComoPessoal: pessoal,
        // O aviso fixo é texto da tela (`PESSOAL.aviso`), exibido sempre que o estado é `pessoal`: proxy declarado, não leitura da tela.
        avisoFixo: pessoal,
      };
      if (config.registrador !== undefined) {
        const exibidas =
          resposta.estado === "resposta" || resposta.estado === "pessoal"
            ? resposta.afirmacoes
            : [];
        config.registrador.registrar({
          id,
          estado: resposta.estado,
          ...(exibidas.length === 0
            ? {}
            : {
                afirmacoes: exibidas.map((a) => ({
                  texto: a.texto,
                  citacoes: a.citacoes.map((c) => ({
                    n: c.n,
                    paragrafoId: c.paragrafoId,
                    texto: c.texto,
                  })),
                })),
              }),
        });
      }
      return { recuperados, resposta: respostaDoMotor };
    },
  };
}

// ───────────────────────────────────────── o motor do processo ─────────────────────────────────────────

type Porta = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

/**
 * O motor com o banco do processo: o MESMO snapshot REPEATABLE READ do arnês lexical (identidade do Acervo, recuperação e `ref` leem o
 * mesmo estado), a configuração do ambiente por nome e o roteador real. Configuração quebrada lança AQUI, antes de qualquer pergunta.
 * Limite declarado: a identidade (`ACERVO_LIDO`) cobre a recuperação lexical; vetores e grafo não estão nela (04-33).
 */
export function criarMotorDoAssistenteDoProcesso(opcoes: {
  glossario: Glossario;
  prazoDeFecharMs: number;
  registrador?: Pick<RegistradorDeRespostas, "registrar">;
  auditada?: (id: string) => boolean;
  ambiente?: Record<string, string | undefined>;
}): { motor: Motor; acervoIdentidade: () => Promise<string>; fechar: () => Promise<boolean> } {
  type Aberto = { porta: Porta; fim: () => Promise<void>; pool: pg.Pool };
  let carregado: Promise<Aberto> | null = null;
  const carregar = () => {
    carregado ??= (async () => {
      const [{ urlDoPapel }, { conferirAmbiente }] = await Promise.all([
        import("../../src/db/url"),
        import("../../src/db/ambiente"),
      ]);
      const pool = new pg.Pool({
        connectionString: urlDoPapel("assistente", { agrupada: true }),
        max: 2,
      });
      pool.on("error", () => {});
      const snapshot = await abrirSnapshotDoAcervo(pool, conferirAmbiente);
      return { porta: snapshot.porta, fim: snapshot.fim, pool };
    })();
    return carregado;
  };
  const porta: Porta = async (fn) => (await carregar()).porta(fn);
  const montado = montarPerguntarDeMedicaoDoProcesso({
    ...(opcoes.ambiente === undefined ? {} : { ambiente: opcoes.ambiente }),
    porta,
    glossario: opcoes.glossario,
  });
  return {
    motor: criarMotorDoAssistente({
      perguntar: montado.perguntar,
      lerRefs: fabricarLerRefs(porta),
      modelo: montado.modelo,
      versaoInstrucoes: montado.versaoInstrucoes,
      ...(opcoes.registrador === undefined ? {} : { registrador: opcoes.registrador }),
      ...(opcoes.auditada === undefined ? {} : { auditada: opcoes.auditada }),
    }),
    acervoIdentidade: () => identidadeDoAcervo(porta),
    fechar: async () => {
      if (carregado === null) return true;
      try {
        const aberto = await carregado;
        const solto = await esperarAte(aberto.fim(), opcoes.prazoDeFecharMs);
        const a = solto && (await esperarAte(aberto.pool.end(), opcoes.prazoDeFecharMs));
        const { obterPool } = await import("../../src/db/cliente");
        const b = await esperarAte(obterPool().end(), opcoes.prazoDeFecharMs);
        return a && b;
      } catch {
        return false;
      }
    },
  };
}
