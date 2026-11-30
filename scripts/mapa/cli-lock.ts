// `pnpm mapa:travar <derivados|ia>` e `pnpm mapa:verificar [--origem]` — CLI do lock do Mapa (FUND-03,
// T-03-14). `verificar` é OFFLINE por padrão: os dois alvos contra o disco (sha256, bytes, orçamento, geração).
// Com `--origem`, RECONSULTA a origem: rebaixa cada bruto da URL fixada no registro, confere o sha256 contra o
// registro e contra o `bruto_sha256` do lock — é a detecção de dado de terceiro regravado na origem. `travar`
// regrava o lock do alvo só quando o conteúdo mudou (arquivo novo ou mudado exige metadados de origem, o que
// o `mapa:derivar` fornece). Saída uma linha por item; nada de segredo nem de conteúdo de origem.

import path from "node:path";
import { pathToFileURL } from "node:url";
import { type Obter, sha256 } from "../ingest/fontes";
import { obterComTeto } from "./baixar";
import {
  ALVOS,
  type AlvoLock,
  conferirLock,
  type LockMapa,
  metadadosSemBruto,
  travar,
} from "./lock";
import { ErroOrigem, lerOrigem, type OrigemMapa, PASTA_ORIGENS } from "./origens";

export type OpcoesVerificar = {
  origem?: boolean;
  pastaOrigens?: string;
  pastaDerivados?: string;
  caminhoLockDerivados?: string;
  pastaIa?: string;
  caminhoLockIa?: string;
  /** Injeto o download nos testes; sem injeção, é o fetch com teto de cada arquivo. */
  obter?: Obter;
};

/**
 * Confere as origens referenciadas pelas entradas do lock de um alvo, com download: cada bruto da origem é
 * rebaixado e conferido contra o registro, e o `bruto_sha256` de cada entrada tem de estar no registro da
 * origem que declara. Uma linha por origem; reprovação é linha `REPROVADO origem <id>: motivo`.
 */
async function verificarOrigensDoAlvo(
  alvo: AlvoLock,
  lock: LockMapa,
  opcoes: OpcoesVerificar,
): Promise<{ linhas: string[]; reprovados: number }> {
  const linhas: string[] = [];
  let reprovados = 0;
  const porOrigem = new Map<string, { caminho: string; bruto_sha256: string }[]>();
  for (const [caminho, entrada] of Object.entries(lock.derivados)) {
    // Texto escrito por modelo não tem bruto de origem para reconsultar (só o alvo ia admite a entrada).
    if (entrada.sem_bruto) continue;
    const lista = porOrigem.get(entrada.origem_id) ?? [];
    lista.push({ caminho, bruto_sha256: entrada.bruto_sha256 });
    porOrigem.set(entrada.origem_id, lista);
  }
  for (const [origemId, entradas] of porOrigem) {
    try {
      const origem: OrigemMapa = lerOrigem(origemId, opcoes.pastaOrigens ?? PASTA_ORIGENS);
      for (const arquivo of origem.arquivos) {
        if (!arquivo.sha256)
          throw new ErroOrigem(
            `${origemId}/${arquivo.nome}: sem sha256 fixado no registro (rode mapa:baixar --fixar)`,
          );
        const obter = opcoes.obter ?? obterComTeto(arquivo.limite_bytes);
        const obtido = sha256(await obter(arquivo.url));
        if (obtido !== arquivo.sha256)
          throw new ErroOrigem(
            `${origemId}/${arquivo.nome}: a origem regravou o arquivo (sha256 ${obtido}, registrado ${arquivo.sha256})`,
          );
      }
      for (const e of entradas) {
        if (!origem.arquivos.some((a) => a.sha256 === e.bruto_sha256))
          throw new ErroOrigem(
            `bruto_sha256 de ${e.caminho} fora do registro da origem ${origemId}`,
          );
      }
      linhas.push(
        `OK origem ${origemId} (${origem.arquivos.length} bruto(s) rebaixado(s) e conferido(s))`,
      );
    } catch (erro) {
      reprovados++;
      linhas.push(`REPROVADO origem ${origemId}: ${(erro as Error).message}`);
    }
  }
  return {
    linhas: linhas.length > 0 ? linhas : [`OK origem (o alvo ${alvo} não referencia origem)`],
    reprovados,
  };
}

/** `pnpm mapa:verificar`: os dois alvos offline e, com `--origem`, a reconsulta das origens. Saída 1 se algo reprova. */
export async function verificarMapa(
  opcoes: OpcoesVerificar = {},
): Promise<{ linhas: string[]; codigo: 0 | 1 }> {
  const linhas: string[] = [];
  let reprovados = 0;
  const alvos: { alvo: AlvoLock; pasta: string; caminhoLock: string }[] = [
    {
      alvo: "derivados",
      pasta: opcoes.pastaDerivados ?? ALVOS.derivados.pasta,
      caminhoLock: opcoes.caminhoLockDerivados ?? ALVOS.derivados.caminhoLock,
    },
    {
      alvo: "ia",
      pasta: opcoes.pastaIa ?? ALVOS.ia.pasta,
      caminhoLock: opcoes.caminhoLockIa ?? ALVOS.ia.caminhoLock,
    },
  ];
  const locks = new Map<AlvoLock, LockMapa>();
  for (const { alvo, pasta, caminhoLock } of alvos) {
    try {
      const lock = conferirLock(alvo, { pasta, caminhoLock });
      locks.set(alvo, lock);
      const n = Object.keys(lock.derivados).length;
      const soma = Object.values(lock.derivados).reduce((t, e) => t + e.bytes, 0);
      linhas.push(
        `OK ${alvo} (${n} arquivo${n === 1 ? "" : "s"}, ${soma} bytes, geracao ${lock.geracao})`,
      );
    } catch (erro) {
      reprovados++;
      linhas.push(`REPROVADO ${alvo}: ${(erro as Error).message}`);
    }
  }
  if (opcoes.origem) {
    for (const { alvo } of alvos) {
      const lock = locks.get(alvo);
      if (!lock) continue; // alvo já reprovado offline: origem não se confere sobre lock quebrado
      const r = await verificarOrigensDoAlvo(alvo, lock, opcoes);
      linhas.push(...r.linhas);
      reprovados += r.reprovados;
    }
  }
  return { linhas, codigo: reprovados > 0 ? 1 : 0 };
}

async function principal(argv: string[]): Promise<number> {
  const subcomando = argv[0];
  if (subcomando === "travar") {
    const alvo = argv[1] as AlvoLock;
    if (alvo !== "derivados" && alvo !== "ia") {
      console.error("uso: pnpm mapa:travar <derivados|ia>");
      return 2;
    }
    try {
      // Alvo ia: os textos escritos por modelo não têm derivador nem bruto; o metadado de cada arquivo é explícito.
      const r = alvo === "ia" ? travar(alvo, { metadados: metadadosSemBruto() }) : travar(alvo);
      if (r.geracao === 0)
        console.log(`mapa:travar ${alvo}: nada a travar (pasta vazia e sem lock)`);
      else
        console.log(
          `mapa:travar ${alvo}: geracao=${r.geracao}${r.mudou ? " (regravado)" : " (inalterado)"}`,
        );
      return 0;
    } catch (erro) {
      console.error(`REPROVADO ${alvo}: ${(erro as Error).message}`);
      return 1;
    }
  }
  if (subcomando === "verificar") {
    const r = await verificarMapa({ origem: argv.includes("--origem") });
    for (const l of r.linhas) console.log(l);
    return r.codigo;
  }
  console.error("uso: pnpm mapa:travar <derivados|ia> | pnpm mapa:verificar [--origem]");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  principal(process.argv.slice(2)).then(
    (codigo) => process.exit(codigo),
    (erro) => {
      console.error(`mapa:lock falhou: ${(erro as Error).message}`);
      process.exit(1);
    },
  );
}
