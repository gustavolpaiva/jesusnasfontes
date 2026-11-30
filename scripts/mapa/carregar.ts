// Carga do Mapa no banco como jnf_carga, a partir dos derivados e dos dados de IA versionados (FUND-03, D-18). O
// esqueleto no desenho do carregador do Acervo: tudo é conferido ANTES de abrir conexão (os dois locks, o orçamento e o
// crédito de cada conjunto); depois UMA transação, sob trava consultiva própria, no ambiente marcado, decide a geração de
// cada alvo lendo o que o banco guarda e roda os passos de `passos.ts`. Um build antigo nunca escreve por cima de um mais
// novo (T-03-25). Só `JNF_CARGA_PASSWORD` e o banco; nenhuma rede, nenhuma credencial nova.
//
// Este módulo só imprime rótulos e contagens: nunca o valor de um dado.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import pg from "pg";
import { decidirAmbiente } from "../../src/db/decidir-ambiente";
import { sanitizarErroDeBanco } from "../../src/db/erro-banco";
import { urlDoPapel } from "../../src/db/url";
import { registrarErro } from "../../src/lib/registro";
import {
  ALVOS,
  type AlvoLock,
  conferirLock,
  type EntradaLock,
  ErroLock,
  type LockMapa,
} from "./lock";
import {
  type AcaoDoAlvo,
  type AlvoDaCarga,
  type ContextoDeCarga,
  PASSOS_DE_CARGA,
  type PassoDeCarga,
} from "./passos";
import {
  conferirCreditos,
  ErroCredito,
  lerRegistroDeConjuntos,
  origensDoLock,
} from "./registro-de-conjuntos";
import { ErroDeReferencia } from "./regras-de-referencia";

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Erro nosso: a mensagem é só rótulo e id, nunca valor de dado; é o que o comando imprime. */
export class ErroCargaMapa extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroCargaMapa";
  }
}

/** Código de saída quando algum passo devolveu conflito (a transação confirmou o resto); distinto de 1 = erro. */
export const CODIGO_DE_CONFLITO = 3;

/** A trava consultiva da carga do Mapa: outra chave que a do Acervo, nunca a mesma. */
export const CHAVE_DA_TRAVA = "jnf-carga-mapa";

const ALVOS_EM_ORDEM = ["derivados", "ia"] as const satisfies readonly AlvoLock[];

export type OpcoesDaCargaMapa = {
  pastaDerivados: string;
  pastaIa: string;
  lockDerivados: string;
  lockIa: string;
  datasetsYaml: string;
  /** Fábrica do cliente do banco. Só é chamada DEPOIS de tudo conferido; o padrão abre a conexão como `jnf_carga`. */
  cliente?: () => Promise<pg.Client>;
};

export type DependenciasDaCargaMapa = {
  escrever?: (linha: string) => void;
  /** Os passos da carga (padrão: `PASSOS_DE_CARGA`). Injetável nos testes. */
  passos?: readonly PassoDeCarga[];
};

export type ResultadoDoPassoNomeado = { nome: string; inseridos: number; atualizados: number };

export type ResultadoDaCargaMapa = {
  alvos: Record<
    AlvoLock,
    { acao: AcaoDoAlvo; geracaoDoLock: number; geracaoDoBanco: number | null }
  >;
  passos: ResultadoDoPassoNomeado[];
  conflitos: string[];
  /** Avisos que não são erro (alvo pulado por geração mais nova no banco). A saída continua 0. */
  avisos: string[];
};

/** Conexão como jnf_carga pelo host direto (transação com trava; o agrupador não serve). Sem rede além do banco. */
export async function abrirCargaDoMapa(): Promise<pg.Client> {
  const cliente = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
  try {
    await cliente.connect();
  } catch (erro) {
    await cliente.end().catch(() => {});
    throw sanitizarErroDeBanco(erro);
  }
  return cliente;
}

const sha256 = (b: Uint8Array): string => createHash("sha256").update(b).digest("hex");

function lerSelo(caminho: string): string {
  try {
    return sha256(readFileSync(caminho));
  } catch {
    throw new ErroCargaMapa(`lock ausente ou ilegível: ${path.basename(caminho)}`);
  }
}

type AlvoConferido = {
  alvo: AlvoLock;
  pasta: string;
  caminhoLock: string;
  lock: LockMapa;
  sha256Lock: string;
};

/** Confere UM alvo contra o disco, offline: arquivos, bytes, sha256, orçamento e formato do lock. Nada de banco. */
function conferirAlvo(alvo: AlvoLock, pasta: string, caminhoLock: string): AlvoConferido {
  const antes = (() => {
    try {
      return lerSelo(caminhoLock);
    } catch {
      return null;
    }
  })();
  let lock: LockMapa;
  try {
    lock = conferirLock(alvo, { pasta, caminhoLock });
  } catch (erro) {
    if (erro instanceof ErroLock) throw new ErroCargaMapa(`${alvo}: ${erro.message}`);
    throw erro;
  }
  const depois = lerSelo(caminhoLock);
  if (antes !== depois) throw new ErroCargaMapa(`${alvo}: o lock mudou enquanto era conferido`);
  return { alvo, pasta, caminhoLock, lock, sha256Lock: depois };
}

type LinhaDoRegistro = { geracao: number; sha256_lock: string };

/** A decisão por alvo, a partir do que o banco guarda. A decisão é tomada DENTRO da transação, sob a trava. */
export function decidirAcao(
  alvo: AlvoLock,
  lock: LockMapa,
  sha256Lock: string,
  noBanco: LinhaDoRegistro | undefined,
): AcaoDoAlvo {
  if (!noBanco) return "rodar";
  if (noBanco.geracao > lock.geracao) return "pular";
  if (noBanco.geracao < lock.geracao) return "rodar";
  // Mesma geração: só é a mesma carga se o sha256 do lock é o mesmo. Outro conteúdo sem a geração subir (lock editado à
  // mão) não tem como dizer qual dos dois é o mais novo, então nada é gravado.
  if (noBanco.sha256_lock === sha256Lock) return "igual";
  throw new ErroCargaMapa(
    `${alvo}: a geração ${lock.geracao} do lock tem outro sha256 que a do banco; a geração tem de subir quando o conteúdo muda (mapa:travar)`,
  );
}

function lerArquivoConferido(a: AlvoConferido, chave: string): Buffer {
  const entrada: EntradaLock | undefined = a.lock.derivados[chave];
  if (!entrada) throw new ErroCargaMapa(`${a.alvo}: arquivo fora do lock: ${chave}`);
  const prefixo = `${ALVOS[a.alvo].prefixo}/`;
  const caminho = path.join(a.pasta, ...chave.slice(prefixo.length).split("/"));
  let bytes: Buffer;
  try {
    bytes = readFileSync(caminho);
  } catch {
    throw new ErroCargaMapa(`${a.alvo}: arquivo do lock ausente: ${chave}`);
  }
  if (bytes.length !== entrada.bytes || sha256(bytes) !== entrada.sha256)
    throw new ErroCargaMapa(`${a.alvo}: arquivo mudou depois de conferido: ${chave}`);
  return bytes;
}

/**
 * Confere os dois locks e o crédito de cada conjunto, TUDO antes de criar o cliente do banco; só então carrega. Erro
 * lança (o comando sai com 1) e nada foi gravado.
 */
export async function executarCargaMapa(
  opcoes: OpcoesDaCargaMapa,
  deps: DependenciasDaCargaMapa = {},
): Promise<ResultadoDaCargaMapa> {
  const escrever = deps.escrever ?? ((l: string) => console.log(l));
  const passos = deps.passos ?? PASSOS_DE_CARGA;

  const conferidos: Record<AlvoLock, AlvoConferido> = {
    derivados: conferirAlvo("derivados", opcoes.pastaDerivados, opcoes.lockDerivados),
    ia: conferirAlvo("ia", opcoes.pastaIa, opcoes.lockIa),
  };
  const registro = lerRegistroDeConjuntos(opcoes.datasetsYaml);
  conferirCreditos(
    ALVOS_EM_ORDEM.flatMap((a) => [...origensDoLock(conferidos[a].lock.derivados)]),
    registro,
  );

  const abrir = opcoes.cliente ?? abrirCargaDoMapa;
  const tx = await abrir();
  try {
    // O lock é o que foi conferido: se o arquivo trocou entre a conferência e a conexão, nada é gravado.
    for (const a of ALVOS_EM_ORDEM)
      if (lerSelo(conferidos[a].caminhoLock) !== conferidos[a].sha256Lock)
        throw new ErroCargaMapa(`${a}: o lock mudou depois de conferido`);

    const resultado = await carregarNaTransacao(tx, conferidos, registro, passos, escrever);
    return resultado;
  } finally {
    await tx.end().catch(() => {});
  }
}

async function carregarNaTransacao(
  tx: pg.Client,
  conferidos: Record<AlvoLock, AlvoConferido>,
  registro: ContextoDeCarga["registro"],
  passos: readonly PassoDeCarga[],
  escrever: (linha: string) => void,
): Promise<ResultadoDaCargaMapa> {
  await tx.query("begin");
  try {
    // A espera pela trava tem prazo: outra carga presa vira erro em 2 minutos, não espera sem fim.
    await tx.query("set local lock_timeout = '120s'");
    await tx.query(`select pg_advisory_xact_lock(hashtext('${CHAVE_DA_TRAVA}'))`);
    await tx.query("set local lock_timeout = 0");
    const amb = await tx.query<{ nome: string }>("select nome from acervo.ambiente");
    if (amb.rows.length !== 1 || !amb.rows[0])
      throw new ErroCargaMapa("marcador de ambiente ausente no banco: rode as migrações");
    decidirAmbiente(amb.rows[0].nome, process.env.VERCEL_ENV);

    const alvos = {} as Record<AlvoLock, AlvoDaCarga>;
    const resultado: ResultadoDaCargaMapa = {
      alvos: {} as ResultadoDaCargaMapa["alvos"],
      passos: [],
      conflitos: [],
      avisos: [],
    };
    for (const a of ALVOS_EM_ORDEM) {
      const c = conferidos[a];
      // A geração é lida AQUI, dentro da transação e sob a trava (a lição do Acervo: decidir fora dela lê retrato velho).
      const linha = (
        await tx.query<LinhaDoRegistro>(
          "select geracao, sha256_lock from acervo.mapa_carga_registro where conjunto = $1 for update",
          [a],
        )
      ).rows[0];
      const acao = decidirAcao(a, c.lock, c.sha256Lock, linha);
      alvos[a] = { acao, lock: c.lock, sha256Lock: c.sha256Lock };
      resultado.alvos[a] = {
        acao,
        geracaoDoLock: c.lock.geracao,
        geracaoDoBanco: linha ? linha.geracao : null,
      };
      escrever(`alvo ${a}: geração ${c.lock.geracao} do lock, ação ${acao}`);
      if (acao === "pular") {
        const aviso = `aviso: o banco já tem a geração ${linha?.geracao} do alvo ${a} e este build traz a ${c.lock.geracao}; a carga não o tocou (build de uma versão anterior?).`;
        resultado.avisos.push(aviso);
        escrever(aviso);
      }
    }

    const ctx: ContextoDeCarga = {
      alvos,
      registro,
      lerArquivo: (alvo, chave) => lerArquivoConferido(conferidos[alvo], chave),
    };
    for (const passo of passos) {
      const r = await passo.rodar(tx, ctx);
      resultado.passos.push({
        nome: passo.nome,
        inseridos: r.inseridos,
        atualizados: r.atualizados,
      });
      escrever(`passo ${passo.nome}: inseridos=${r.inseridos} atualizados=${r.atualizados}`);
      for (const aviso of r.avisos ?? []) {
        resultado.avisos.push(aviso);
        escrever(aviso);
      }
      for (const conflito of r.conflitos) {
        resultado.conflitos.push(conflito);
        escrever(`conflito: ${conflito}`);
      }
    }

    // A geração só sobe (nunca desce) e só depois de todos os passos: um passo que falha desfaz tudo, inclusive isto.
    for (const a of ALVOS_EM_ORDEM) {
      if (alvos[a].acao !== "rodar") continue;
      const gravado = await tx.query(
        `insert into acervo.mapa_carga_registro (conjunto, geracao, sha256_lock) values ($1, $2, $3)
         on conflict (conjunto) do update set geracao = excluded.geracao, sha256_lock = excluded.sha256_lock,
           carregado_em = now()
         where acervo.mapa_carga_registro.geracao < excluded.geracao`,
        [a, alvos[a].lock.geracao, alvos[a].sha256Lock],
      );
      if (gravado.rowCount !== 1)
        throw new ErroCargaMapa(
          `${a}: o registro de geração não aceitou a subida (a geração nunca desce)`,
        );
    }
    await tx.query("commit");
    return resultado;
  } catch (erro) {
    await tx.query("rollback").catch(() => {});
    throw erro;
  }
}

/** 0 limpo; 3 quando algum passo devolveu conflito (a carga do resto aconteceu). Alvo pulado por geração é só aviso. */
export function codigoDeSaida(r: ResultadoDaCargaMapa): number {
  return r.conflitos.length > 0 ? CODIGO_DE_CONFLITO : 0;
}

const USO =
  "Uso: mapa:carregar [--derivados <pasta>] [--ia <pasta>] [--lock-derivados <arquivo>] [--lock-ia <arquivo>] [--datasets <arquivo>]";

const OPCOES_DE_CAMINHO = {
  "--derivados": "pastaDerivados",
  "--ia": "pastaIa",
  "--lock-derivados": "lockDerivados",
  "--lock-ia": "lockIa",
  "--datasets": "datasetsYaml",
} as const;

export function lerOpcoes(argumentos: string[]): Omit<OpcoesDaCargaMapa, "cliente"> {
  const o: Omit<OpcoesDaCargaMapa, "cliente"> = {
    pastaDerivados: ALVOS.derivados.pasta,
    pastaIa: ALVOS.ia.pasta,
    lockDerivados: ALVOS.derivados.caminhoLock,
    lockIa: ALVOS.ia.caminhoLock,
    datasetsYaml: path.join(RAIZ, "data", "datasets.yaml"),
  };
  for (let i = 0; i < argumentos.length; i += 2) {
    const flag = argumentos[i] as string;
    const campo = (OPCOES_DE_CAMINHO as Record<string, keyof typeof o | undefined>)[flag];
    const valor = argumentos[i + 1];
    if (!campo || !valor) throw new ErroCargaMapa(USO);
    o[campo] = path.resolve(valor);
  }
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  Promise.resolve()
    .then(() => executarCargaMapa(lerOpcoes(process.argv.slice(2))))
    .then(
      (r) => {
        console.log(
          `mapa:carregar: ${r.passos.length} passos, ${r.conflitos.length} conflitos, ${r.avisos.length} avisos`,
        );
        process.exit(codigoDeSaida(r));
      },
      (erro) => {
        // Só erro nosso mostra texto; o resto vai só com código e classe (a URL do banco é segredo).
        if (
          erro instanceof ErroCargaMapa ||
          erro instanceof ErroCredito ||
          erro instanceof ErroDeReferencia
        )
          console.error(erro.message);
        else registrarErro("mapa-carregar", erro);
        process.exit(1);
      },
    );
}
