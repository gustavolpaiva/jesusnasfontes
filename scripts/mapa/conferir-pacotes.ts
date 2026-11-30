// `tsx scripts/mapa/conferir-pacotes.ts [--instalado]` — portão de legitimidade dos quatro pacotes novos da
// Fase 3 (plano 03-01; T-03-01, T-03-SC; D-22, D-38). Compara, por máquina e contra o registro npm, o integrity,
// o repositório, os mantenedores, o tarball e os scripts de cada pacote ANTES de instalar; com `--instalado`
// confere também que o `package.json` fixa a versão exata e que o `pnpm-lock.yaml` guarda o mesmo integrity,
// vindo do registro (nunca de git, tarball avulso nem diretório).
//
// Scripts de ciclo de vida, duas classes (decisão do dono D-38, 29/11/2026):
// - `preinstall`, `install`, `postinstall`: rodam na instalação a partir do registro. Presença = REPROVA, sempre.
// - `prepare`, `prepack`, `prepublish`: o npm/pnpm só os roda em instalação por git ou diretório local e ao
//   empacotar, NUNCA ao instalar um tarball do registro. Mesmo assim reprovam, a menos que o par
//   `pacote@versão` + nome do script + comando exato esteja em `lifecycleRevisado` abaixo (revisado e
//   permitido só para as versões listadas na D-38). Versão fora da lista, script a mais ou comando diferente
//   do revisado reprova. O tarball precisa vir de `registry.npmjs.org` (é isso que mantém `prepare` inerte).
//
// Saída: só nomes de pacote, versão, integrity (dado público) e a regra reprovada; nunca e-mail de mantenedor.
// Exit 0 confere · 1 reprova · 2 INDETERMINADO (`npm view` falhou, forma inesperada, arquivo ilegível): nunca
// lido como "confere".

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseAllDocuments } from "yaml";

export type PacoteEsperado = {
  readonly nome: string;
  readonly versao: string;
  readonly integrity: string;
  /** `github.com/<dono>/<repo>`, sem protocolo nem `.git`. */
  readonly repositorio: string;
  /** Nomes que precisam estar entre os mantenedores (comparação por nome, nunca por e-mail). */
  readonly mantenedores: readonly string[];
  /** Scripts de ciclo (`prepare`, `prepack`, `prepublish`) lidos e permitidos para ESTA versão: nome → comando. */
  readonly lifecycleRevisado: Readonly<Record<string, string>>;
};

// Integrity do sigma: o da pesquisa (03-RESEARCH). Dos outros três: lido do registro em 29/11/2026
// (`npm view <pacote>@<versão> --json`, só leitura) e fixado aqui; a pesquisa não os havia registrado.
export const PACOTES_ESPERADOS: readonly PacoteEsperado[] = [
  {
    nome: "sigma",
    versao: "4.0.6",
    integrity:
      "sha512-3yD7On7NLHGMkBcG2fyhIECxkliqZ+lVcTBS1Lfm/qnndQVGMB+Xp2qL1A/co1qUJAM5bKank3cSrNO5L6J9Zw==",
    repositorio: "github.com/jacomyal/sigma.js",
    mantenedores: ["jacomyal", "yomguithereal"],
    lifecycleRevisado: {},
  },
  {
    nome: "graphology",
    versao: "0.26.0",
    integrity:
      "sha512-8SSImzgUUYC89Z042s+0r/vMibY7GX/Emz4LDO5e7jYXhuoWfHISPFJYjpRLUSJGq6UQ6xlenvX1p/hJdfXuXg==",
    repositorio: "github.com/graphology/graphology",
    mantenedores: ["yomguithereal"],
    // Constrói o `dist` de quem instala o repositório por git; o tarball do registro já traz o `dist` pronto.
    lifecycleRevisado: { prepare: "npm run build" },
  },
  {
    nome: "graphology-types",
    versao: "0.24.8",
    integrity:
      "sha512-hDRKYXa8TsoZHjgEaysSRyPdT6uB78Ci8WnjgbStlQysz7xR52PInxNsmnB7IBOM1BhikxkNyCVEFgmPKnpx3Q==",
    repositorio: "github.com/graphology/graphology",
    mantenedores: ["yomguithereal"],
    lifecycleRevisado: {},
  },
  {
    nome: "fflate",
    versao: "0.8.3",
    integrity:
      "sha512-tbZNuJrLwGUp3zshBtdy4W+ORxZuIh8a5ilyIEQDC5rY1f3U20JMry0Ll3WBzU58EZKsEuJFXhb5gwv8CsPvgA==",
    repositorio: "github.com/101arrowz/fflate",
    mantenedores: ["101arrowz"],
    // Roda só ao empacotar (`npm pack`/`publish`) e em instalação por git; nunca no tarball do registro.
    lifecycleRevisado: { prepack: "npm run build && npm run test" },
  },
];

// Dependências transitivas dos quatro pacotes, conferidas por leitura em 29/11/2026 (ver `medicoes/pacotes-fase3.md`):
// MIT, sem script de instalação, tarball do registro oficial. Qualquer transitivo novo ou diferente cai no portão
// (`transitivo-nao-revisado`) até alguém revisá-lo e acrescentá-lo aqui.
export const TRANSITIVOS_REVISADOS: readonly { nome: string; versao: string; integrity: string }[] =
  [
    {
      nome: "events",
      versao: "3.3.0",
      integrity:
        "sha512-mQw+2fkQbALzQ7V0MY0IqdnXNOeTtP4r0lN9z7AAawCXgqea7bDii20AYrIBrFd/Hx0M2Ocz6S111CaFkUcb0Q==",
    },
    {
      nome: "graphology-utils",
      versao: "2.5.2",
      integrity:
        "sha512-ckHg8MXrXJkOARk56ZaSCM1g1Wihe2d6iTmz1enGOz4W/l831MBCKSayeFQfowgF8wd+PQ4rlch/56Vs/VZLDQ==",
    },
  ];

// Só estas versões foram autorizadas pelo dono (D-38) a carregar script de ciclo revisado.
const VERSOES_D38: ReadonlySet<string> = new Set(
  PACOTES_ESPERADOS.map((p) => `${p.nome}@${p.versao}`),
);

const SCRIPTS_DE_INSTALACAO = ["preinstall", "install", "postinstall"] as const;
const SCRIPTS_DE_CICLO = ["prepare", "prepack", "prepublish"] as const;
const PREFIXO_TARBALL = "https://registry.npmjs.org/";

export type Falha = { pacote: string; regra: string };
export type Resultado = {
  falhas: Falha[];
  indeterminado: boolean;
  /** Scripts de ciclo presentes no registro e aceitos por estarem revisados. */
  cicloRevisado: string[];
};

const idDe = (p: PacoteEsperado): string => `${p.nome}@${p.versao}`;

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function normalizarRepositorio(v: unknown): string | null {
  const url = typeof v === "string" ? v : ehObjeto(v) && typeof v.url === "string" ? v.url : null;
  if (url === null) return null;
  return url
    .trim()
    .replace(/^git\+/, "")
    .replace(/^(ssh|https?|git):\/\//, "")
    .replace(/^git@/, "")
    .replace(/^github\.com:/, "github.com/")
    .replace(/\.git$/, "")
    .replace(/\/$/, "")
    .toLowerCase();
}

function nomesDeMantenedores(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const nomes: string[] = [];
  for (const m of v) {
    if (typeof m === "string") nomes.push(m.split(" <")[0]?.trim() ?? "");
    else if (ehObjeto(m) && typeof m.name === "string") nomes.push(m.name.trim());
    else return null;
  }
  return nomes;
}

export function conferirPacote(esperado: PacoteEsperado, registro: unknown): Resultado {
  const id = idDe(esperado);
  const r: Resultado = { falhas: [], indeterminado: false, cicloRevisado: [] };
  const falha = (regra: string) => r.falhas.push({ pacote: id, regra });

  if (
    !ehObjeto(registro) ||
    typeof registro.name !== "string" ||
    typeof registro.version !== "string"
  ) {
    r.indeterminado = true;
    return r;
  }
  if (!ehObjeto(registro.dist)) {
    r.indeterminado = true;
    return r;
  }
  if (registro.scripts !== undefined && !ehObjeto(registro.scripts)) {
    r.indeterminado = true;
    return r;
  }
  const scripts = (registro.scripts ?? {}) as Record<string, unknown>;

  if (registro.name !== esperado.nome) falha("nome");
  if (registro.version !== esperado.versao) falha("versao");

  if (registro.dist.integrity !== esperado.integrity) falha("integrity");
  const tarball = registro.dist.tarball;
  if (typeof tarball !== "string" || !tarball.startsWith(PREFIXO_TARBALL)) falha("tarball");

  if (normalizarRepositorio(registro.repository) !== esperado.repositorio) falha("repositorio");

  const mantenedores = nomesDeMantenedores(registro.maintainers);
  if (mantenedores === null || !esperado.mantenedores.every((m) => mantenedores.includes(m)))
    falha("mantenedores");

  if (SCRIPTS_DE_INSTALACAO.some((s) => s in scripts)) falha("script-de-instalacao");

  for (const nome of SCRIPTS_DE_CICLO) {
    if (!(nome in scripts)) continue;
    if (!VERSOES_D38.has(id)) {
      falha("versao-fora-da-lista-revisada");
      continue;
    }
    const revisado = esperado.lifecycleRevisado[nome];
    if (revisado !== undefined && scripts[nome] === revisado) r.cicloRevisado.push(nome);
    else falha("script-de-ciclo-nao-revisado");
  }
  return r;
}

export type RespostaConsulta = { ok: boolean; json?: string };
export type Consulta = (p: PacoteEsperado) => RespostaConsulta;

// Argumentos em lista, nunca texto de shell. Qualquer falha (rede, timeout, pacote inexistente) é "não medido".
export function consultarNpm(p: PacoteEsperado): RespostaConsulta {
  try {
    const json = execFileSync("npm", ["view", idDe(p), "--json"], {
      encoding: "utf8",
      timeout: 60_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return { ok: true, json };
  } catch {
    return { ok: false };
  }
}

const ARQUIVO_LOCK = "pnpm-lock.yaml";

// Versão no formato do lock sem o sufixo de peers: `0.26.0(graphology-types@0.24.8)` vira `0.26.0`. Qualquer outra
// forma (alias `npm:`, `link:`, `file:`, tarball, git, número solto) devolve `null` e é tratada como não revisada.
const VERSAO_DO_REGISTRO = /^(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?)(\(.*\))?$/;
function versaoLimpa(v: unknown): string | null {
  if (typeof v !== "string") return null;
  return VERSAO_DO_REGISTRO.exec(v)?.[1] ?? null;
}

const SECOES_DE_DECLARACAO = ["dependencies", "devDependencies", "optionalDependencies"] as const;

// Chave de sobrescrita (`overrides`, `resolutions`, `patchedDependencies`) que MENCIONA um pacote revisado. A
// gramática dos seletores do pnpm (`sigma@>=4`, `pai>sigma`, `@escopo/x@1`) não é interpretada de propósito:
// qualquer menção ao nome, em qualquer posição, reprova. Falso positivo é aceitável; aprovar indevido, não.
function nomeTocado(chave: string, nomes: ReadonlySet<string>): boolean {
  const minuscula = chave.toLowerCase();
  for (const nome of nomes) if (minuscula.includes(nome)) return true;
  return false;
}

// Só vale a forma do registro: `resolution` com `integrity` igual ao esperado e nenhuma outra propriedade
// (`tarball`, `type`, `repo`, `commit`, `directory`...). Comparação por igualdade exata sobre o YAML já
// interpretado, nunca por busca de texto (comentário e chave entre aspas não enganam).
function conferirResolucao(
  id: string,
  pacotes: Record<string, unknown>,
  integrity: string,
  falhas: Falha[],
): void {
  const entrada = pacotes[id];
  const resolucao = ehObjeto(entrada) ? entrada.resolution : undefined;
  if (!ehObjeto(resolucao) || resolucao.integrity !== integrity) {
    falhas.push({ pacote: id, regra: "integrity-no-lock" });
    return;
  }
  if (Object.keys(resolucao).some((k) => k !== "integrity")) {
    falhas.push({ pacote: id, regra: "origem-no-lock" });
  }
}

// O documento do projeto é o ÚLTIMO do arquivo (é o que o pnpm lê); os anteriores são o do próprio pnpm e não
// podem declarar dependências do projeto. Chaves de merge (`<<`) são expandidas antes de validar, como faz o
// leitor do pnpm; chave repetida e alias em excesso são erro de leitura.
function documentoDoProjeto(lock: string): Record<string, unknown> | "ilegivel" | "forma" {
  let docs: ReturnType<typeof parseAllDocuments>;
  try {
    docs = parseAllDocuments(lock, { merge: true });
  } catch {
    return "ilegivel";
  }
  if (docs.length === 0 || docs.some((d) => d.errors.length > 0)) return "ilegivel";
  const js: Record<string, unknown>[] = [];
  for (const d of docs) {
    let v: unknown;
    try {
      v = d.toJS();
    } catch {
      return "ilegivel";
    }
    if (!ehObjeto(v) || !ehObjeto(v.importers) || !ehObjeto(v.importers["."])) return "forma";
    js.push(v);
  }
  const declaraDependencias = (doc: Record<string, unknown>): boolean => {
    const raiz = (doc.importers as Record<string, unknown>)["."] as Record<string, unknown>;
    return SECOES_DE_DECLARACAO.some((campo) => raiz[campo] !== undefined);
  };
  const ultimo = js[js.length - 1] as Record<string, unknown>;
  if (js.slice(0, -1).some(declaraDependencias) || !declaraDependencias(ultimo)) return "forma";
  return ultimo;
}

export function conferirInstalado(packageJson: string, lock: string): Falha[] {
  const falhas: Falha[] = [];
  let pkg: unknown;
  try {
    pkg = JSON.parse(packageJson);
  } catch {
    return [{ pacote: "package.json", regra: "package-json-ilegivel" }];
  }
  const nomesRevisados: ReadonlySet<string> = new Set([
    ...PACOTES_ESPERADOS.map((p) => p.nome),
    ...TRANSITIVOS_REVISADOS.map((t) => t.nome),
  ]);
  const raizPkg = ehObjeto(pkg) ? pkg : {};
  // O nome do pacote tem de estar em UMA seção só, com a versão exata (uma segunda seção sobrescreve a primeira).
  for (const p of PACOTES_ESPERADOS) {
    const valores: unknown[] = [];
    for (const campo of [...SECOES_DE_DECLARACAO, "peerDependencies"] as const) {
      const bloco = raizPkg[campo];
      if (ehObjeto(bloco) && p.nome in bloco) valores.push(bloco[p.nome]);
    }
    if (valores.length !== 1 || valores[0] !== p.versao)
      falhas.push({ pacote: idDe(p), regra: "versao-exata" });
  }
  const pnpmPkg = ehObjeto(raizPkg.pnpm) ? raizPkg.pnpm : {};
  for (const bloco of [
    raizPkg.overrides,
    raizPkg.resolutions,
    pnpmPkg.overrides,
    pnpmPkg.patchedDependencies,
  ]) {
    if (ehObjeto(bloco) && Object.keys(bloco).some((k) => nomeTocado(k, nomesRevisados))) {
      falhas.push({ pacote: "package.json", regra: "sobrescrita-no-package-json" });
      break;
    }
  }

  const doc = documentoDoProjeto(lock);
  if (doc === "ilegivel") return [...falhas, { pacote: ARQUIVO_LOCK, regra: "lock-ilegivel" }];
  if (doc === "forma") return [...falhas, { pacote: ARQUIVO_LOCK, regra: "lock-forma-inesperada" }];

  const importers = doc.importers as Record<string, unknown>;
  const raiz = importers["."] as Record<string, unknown>;
  if (
    (doc.packages !== undefined && !ehObjeto(doc.packages)) ||
    (doc.snapshots !== undefined && !ehObjeto(doc.snapshots))
  ) {
    return [...falhas, { pacote: ARQUIVO_LOCK, regra: "lock-forma-inesperada" }];
  }
  const pacotes = (doc.packages ?? {}) as Record<string, unknown>;
  const snapshots = (doc.snapshots ?? {}) as Record<string, unknown>;
  const conhecidos = new Set<string>(PACOTES_ESPERADOS.map(idDe));
  for (const t of TRANSITIVOS_REVISADOS) conhecidos.add(`${t.nome}@${t.versao}`);

  // Toda seção do importador presente tem de ter a forma que o pnpm exige: mapa de nome -> {specifier, version}
  // em texto. Seção ou entrada fora disso reprova (nunca é ignorada, mesmo com as quatro entradas válidas).
  const importadorValido = SECOES_DE_DECLARACAO.every((campo) => {
    const bloco = raiz[campo];
    if (bloco === undefined) return true;
    return (
      ehObjeto(bloco) &&
      Object.values(bloco).every(
        (e) => ehObjeto(e) && typeof e.specifier === "string" && typeof e.version === "string",
      )
    );
  });
  if (!importadorValido) falhas.push({ pacote: ARQUIVO_LOCK, regra: "importador-invalido" });

  // Colisão de chave: uma chave de `packages` ou `snapshots` que nomeia um pacote revisado tem de ser exatamente
  // a versão revisada (com sufixo de peers, nos snapshots). `sigma@4.0.6+x` ou `events@3.3.1` reprovam: o pnpm
  // pode tratar variações de versão como o mesmo pacote e fazer a entrada falsa sobrescrever a legítima.
  const revisadas = new Map<string, string>();
  for (const p of PACOTES_ESPERADOS) revisadas.set(p.nome, p.versao);
  for (const t of TRANSITIVOS_REVISADOS) revisadas.set(t.nome, t.versao);
  for (const [secao, mapa] of [
    ["packages", pacotes],
    ["snapshots", snapshots],
  ] as const) {
    for (const chave of Object.keys(mapa)) {
      const nome = chave.startsWith("@")
        ? `@${chave.slice(1).split("@")[0]}`
        : (chave.split("@")[0] ?? "");
      const esperada = revisadas.get(nome);
      if (esperada === undefined) continue;
      const resto = chave.slice(nome.length + 1);
      const exata = secao === "packages" ? resto === esperada : versaoLimpa(resto) === esperada;
      if (!exata) falhas.push({ pacote: chave, regra: "chave-colidente" });
    }
  }

  // Sobrescrita por fora do que o dono revisou: overrides/patches no lock, ou hook de pnpmfile.
  const sobrescreve =
    "pnpmfileChecksum" in doc ||
    ["overrides", "patchedDependencies"].some((campo) => {
      const bloco = doc[campo];
      return (
        bloco !== undefined &&
        (!ehObjeto(bloco) || Object.keys(bloco).some((k) => nomeTocado(k, nomesRevisados)))
      );
    });
  if (sobrescreve) falhas.push({ pacote: ARQUIVO_LOCK, regra: "sobrescrita-no-lock" });

  // Cadeia: importador -> versão selecionada -> entrada de `packages` com `resolution`; depois a árvore de
  // `snapshots` alcançável, em que todo pacote tem de ser um dos revisados e toda estrutura tem de ter a forma
  // esperada (estrutura inválida reprova; nunca é descartada em silêncio).
  const fila: string[] = [];
  const vistos = new Set<string>();
  for (const p of PACOTES_ESPERADOS) {
    const id = idDe(p);
    const selecoes: Record<string, unknown>[] = [];
    for (const campo of SECOES_DE_DECLARACAO) {
      const bloco = raiz[campo];
      if (ehObjeto(bloco) && p.nome in bloco) {
        const e = bloco[p.nome];
        selecoes.push(ehObjeto(e) ? e : {});
      }
    }
    const selecionada = selecoes.length === 1 ? selecoes[0] : undefined;
    if (
      !selecionada ||
      selecionada.specifier !== p.versao ||
      versaoLimpa(selecionada.version) !== p.versao
    ) {
      falhas.push({ pacote: id, regra: "versao-selecionada" });
      continue;
    }
    conferirResolucao(id, pacotes, p.integrity, falhas);
    const chaveSnapshot = `${p.nome}@${String(selecionada.version)}`;
    if (!(chaveSnapshot in snapshots)) {
      falhas.push({ pacote: id, regra: "snapshot-ausente" });
      continue;
    }
    fila.push(chaveSnapshot);
  }
  for (const t of TRANSITIVOS_REVISADOS) {
    conferirResolucao(`${t.nome}@${t.versao}`, pacotes, t.integrity, falhas);
  }

  const naoRevisados = new Set<string>();
  while (fila.length > 0) {
    const chave = fila.pop() as string;
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    const idSnapshot = chave.split("(")[0] ?? chave;
    const snap = snapshots[chave];
    if (!ehObjeto(snap)) {
      falhas.push({ pacote: idSnapshot, regra: "snapshot-invalido" });
      continue;
    }
    for (const campo of ["dependencies", "optionalDependencies"] as const) {
      const deps = snap[campo];
      if (deps === undefined) continue;
      if (!ehObjeto(deps)) {
        falhas.push({ pacote: idSnapshot, regra: "snapshot-invalido" });
        continue;
      }
      for (const [nome, versao] of Object.entries(deps)) {
        const limpa = versaoLimpa(versao);
        if (limpa === null) {
          naoRevisados.add(`${nome}@?`);
          continue;
        }
        const id = `${nome}@${limpa}`;
        if (!conhecidos.has(id)) {
          naoRevisados.add(id);
          continue;
        }
        fila.push(`${nome}@${String(versao)}`);
      }
    }
  }
  for (const id of [...naoRevisados].sort())
    falhas.push({ pacote: id, regra: "transitivo-nao-revisado" });
  return falhas;
}

export type Dependencias = {
  consultar?: Consulta;
  /** Lê `package.json` ou `pnpm-lock.yaml` da raiz do produto; `null` = ilegível. */
  lerArquivo?: (nome: "package.json" | "pnpm-lock.yaml") => string | null;
};

const RAIZ_PRODUTO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function lerDaRaiz(nome: "package.json" | "pnpm-lock.yaml"): string | null {
  try {
    return readFileSync(path.join(RAIZ_PRODUTO, nome), "utf8");
  } catch {
    return null;
  }
}

export function executar(
  opcoes: { instalado: boolean },
  deps: Dependencias = {},
): { codigo: 0 | 1 | 2; saida: string[] } {
  const consultar = deps.consultar ?? consultarNpm;
  const lerArquivo = deps.lerArquivo ?? lerDaRaiz;
  const saida: string[] = [];
  let reprovou = false;
  let indeterminado = false;

  for (const p of PACOTES_ESPERADOS) {
    const resposta = consultar(p);
    let registro: unknown;
    if (resposta.ok && typeof resposta.json === "string") {
      try {
        registro = JSON.parse(resposta.json);
      } catch {
        registro = undefined;
      }
    }
    const r = conferirPacote(p, registro);
    if (r.falhas.length > 0) {
      reprovou = true;
      for (const f of r.falhas) saida.push(`REPROVA ${f.pacote} regra=${f.regra}`);
    } else if (r.indeterminado) {
      indeterminado = true;
      saida.push(`INDETERMINADO ${idDe(p)} (registro sem resposta ou em forma inesperada)`);
    } else {
      const ciclo =
        r.cicloRevisado.length > 0 ? ` ciclo-revisado=${r.cicloRevisado.join(",")}` : "";
      saida.push(`CONFERE ${idDe(p)} integrity=${p.integrity}${ciclo}`);
    }
  }

  if (opcoes.instalado) {
    const pacoteJson = lerArquivo("package.json");
    const lock = lerArquivo("pnpm-lock.yaml");
    if (pacoteJson === null || lock === null) {
      indeterminado = true;
      saida.push("INDETERMINADO package.json ou pnpm-lock.yaml ilegível");
    } else {
      const falhas = conferirInstalado(pacoteJson, lock);
      for (const f of falhas) saida.push(`REPROVA ${f.pacote} regra=${f.regra}`);
      if (falhas.length > 0) reprovou = true;
      else saida.push("CONFERE instalado: versões exatas e integrity no lock");
    }
  }

  const codigo = reprovou ? 1 : indeterminado ? 2 : 0;
  return { codigo, saida };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const desconhecido = args.filter((a) => a !== "--instalado");
  if (desconhecido.length > 0) {
    console.error("uso: tsx scripts/mapa/conferir-pacotes.ts [--instalado]");
    process.exit(2);
  }
  const r = executar({ instalado: args.includes("--instalado") });
  for (const linha of r.saida) console.log(linha);
  process.exit(r.codigo);
}
