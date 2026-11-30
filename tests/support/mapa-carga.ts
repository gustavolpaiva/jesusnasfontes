import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { stringify } from "yaml";
import { ALVOS, type AlvoLock, travar } from "../../scripts/mapa/lock";

// Montagem de uma carga do Mapa inteira em disco temporário (pastas de derivados e de dados de IA, os dois locks e o
// registro de conjuntos), para os testes do carregador sem tocar nos arquivos versionados. Os dois alvos e o registro
// ficam em arquivos próprios deste diretório; nada aqui lê rede nem banco.

export type EntradaDeFixture = { caminho: string; conteudo: string; origemId: string };

export type RegistroDeFixture = {
  id: string;
  licenca?: string;
  commit?: string;
  /** Revisão do crédito (padrão: ausente no arquivo, que vale 1). */
  revisao?: number;
  /** Sem esta chave o campo some (para provar o crédito incompleto). */
  omitir?: string[];
};

export type CargaDeFixture = {
  raiz: string;
  pastaDerivados: string;
  pastaIa: string;
  lockDerivados: string;
  lockIa: string;
  datasetsYaml: string;
  /** Argumentos de linha de comando equivalentes (para rodar o carregador como processo). */
  argumentos: string[];
  limpar: () => void;
};

const BRUTO = "b".repeat(64);

export const registroValido = (r: RegistroDeFixture): Record<string, unknown> => {
  const licenca = r.licenca ?? "CC BY 4.0";
  const completo: Record<string, unknown> = {
    nome: `Conjunto ${r.id}`,
    autores: ["Autora de teste"],
    licenca,
    url_licenca: "https://exemplo.org/licenca",
    fonte: "https://exemplo.org/origem",
    commit: r.commit ?? `commit-${r.id}`,
    data_versao: "2026-11-30",
    alteracoes: "Alteração de teste.",
    ...(licenca.startsWith("CC BY") ? { credito_literal: "Crédito literal de teste." } : {}),
    ...(r.revisao === undefined ? {} : { revisao: r.revisao }),
  };
  for (const campo of r.omitir ?? []) delete completo[campo];
  return completo;
};

export function gravarRegistro(caminho: string, registros: readonly RegistroDeFixture[]): void {
  const doc: Record<string, unknown> = {};
  for (const r of registros) doc[r.id] = registroValido(r);
  writeFileSync(caminho, stringify(doc));
}

function gravarAlvo(
  alvo: AlvoLock,
  pasta: string,
  caminhoLock: string,
  entradas: readonly EntradaDeFixture[],
): void {
  mkdirSync(pasta, { recursive: true });
  const metadados: Record<string, { origem_id: string; bruto_sha256: string }> = {};
  for (const e of entradas) {
    const destino = path.join(pasta, ...e.caminho.split("/"));
    mkdirSync(path.dirname(destino), { recursive: true });
    writeFileSync(destino, e.conteudo);
    metadados[`${ALVOS[alvo].prefixo}/${e.caminho}`] = {
      origem_id: e.origemId,
      bruto_sha256: BRUTO,
    };
  }
  travar(alvo, { pasta, caminhoLock, metadados });
}

export const DERIVADOS_PADRAO: readonly EntradaDeFixture[] = [
  { caminho: "um.tsv", conteudo: "a\tb\n1\t2\n", origemId: "origem-a" },
  { caminho: "pasta/dois.tsv", conteudo: "c\td\n3\t4\n", origemId: "origem-b" },
];
export const IA_PADRAO: readonly EntradaDeFixture[] = [
  { caminho: "nomes.yaml", conteudo: "nomes:\n  - um\n", origemId: "origem-ia" },
];

export function montarCarga(
  opcoes: {
    derivados?: readonly EntradaDeFixture[];
    ia?: readonly EntradaDeFixture[];
    registros?: readonly RegistroDeFixture[];
  } = {},
): CargaDeFixture {
  const raiz = mkdtempSync(path.join(tmpdir(), "jnf-carga-mapa-"));
  const derivados = opcoes.derivados ?? DERIVADOS_PADRAO;
  const ia = opcoes.ia ?? IA_PADRAO;
  const pastaDerivados = path.join(raiz, "mapa-derivados");
  const pastaIa = path.join(raiz, "mapa-ia");
  const lockDerivados = path.join(raiz, "mapa-derivados.lock.json");
  const lockIa = path.join(raiz, "mapa-ia.lock.json");
  const datasetsYaml = path.join(raiz, "datasets.yaml");
  gravarAlvo("derivados", pastaDerivados, lockDerivados, derivados);
  gravarAlvo("ia", pastaIa, lockIa, ia);
  const ids = [...new Set([...derivados, ...ia].map((e) => e.origemId))];
  gravarRegistro(datasetsYaml, opcoes.registros ?? ids.map((id) => ({ id })));
  return {
    raiz,
    pastaDerivados,
    pastaIa,
    lockDerivados,
    lockIa,
    datasetsYaml,
    argumentos: [
      "--derivados",
      pastaDerivados,
      "--ia",
      pastaIa,
      "--lock-derivados",
      lockDerivados,
      "--lock-ia",
      lockIa,
      "--datasets",
      datasetsYaml,
    ],
    limpar: () => rmSync(raiz, { recursive: true, force: true }),
  };
}

/** Troca o conteúdo de um derivado e regrava o lock do alvo (a geração sobe 1), como o `mapa:travar` faz. */
export function mudarArquivo(
  c: CargaDeFixture,
  alvo: AlvoLock,
  caminho: string,
  conteudo: string,
  origemId: string,
): void {
  const pasta = alvo === "derivados" ? c.pastaDerivados : c.pastaIa;
  const caminhoLock = alvo === "derivados" ? c.lockDerivados : c.lockIa;
  writeFileSync(path.join(pasta, ...caminho.split("/")), conteudo);
  travar(alvo, {
    pasta,
    caminhoLock,
    metadados: {
      [`${ALVOS[alvo].prefixo}/${caminho}`]: { origem_id: origemId, bruto_sha256: BRUTO },
    },
  });
}
