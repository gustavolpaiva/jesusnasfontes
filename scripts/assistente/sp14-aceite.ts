// Medição SP-14 (plano 04-37b): taxa de aceite do validador por Motivo, só a metade aberta.
// Roda ANTES de congelar o prompt e o limiar; o resultado vai ao dono. Mexer em limiar depois
// de ver a metade reservada é proibido. A guarda do plano 04-37a (`exigirAutorizacaoDeSpike`)
// é a PRIMEIRA instrução: sem token, sem flag, sem grupo `aberto` ou `--grupo reservado`
// nenhuma execução toca o banco. O script NUNCA muda o limiar, o prompt nem a definição: só
// conta. JSON de contagens FORA do produto; nenhum texto de pergunta, afirmação ou trecho sai.

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stringify as yamlStringify } from "yaml";
import type { Glossario } from "../../src/modules/assistente/expansao";
import type { Motivo } from "../../src/modules/assistente/validador-citacao";
import {
  CATEGORIAS,
  CRITERIOS_PADRAO,
  carregarPerguntas,
  executar as executarArnesPadrao,
  GLOSSARIO_PADRAO,
  type Motor,
  type OpcoesDeExecucao,
  RAIZ_DO_PRODUTO,
  type SaidaDeExecucao,
  saidaDentroDoProduto,
} from "./arnes";
import { interpretarGlossarioYaml } from "./glossario-esquema";
import { exigirAutorizacaoDeSpike } from "./guarda-do-token";
import { criarMotorDoAssistenteDoProcesso } from "./motor-do-assistente";
import { configuracaoDaAutorizacao } from "./sp13-motor";

export const FRASE_AO_DONO =
  "levar o dado ao dono: relaxar o léxico ou forçar o vocabulário do modelo (D-55)";

export const USO =
  "uso: sp14-aceite --perguntas <arquivo> --grupo aberto --fatia <inicio>-<fim> [--saida <pasta>] [--contra-ficticia <url> | --confirmo-token-real] | --somar <arquivo> [--somar <arquivo>...]";

const SAIDA_PADRAO = path.resolve(
  RAIZ_DO_PRODUTO,
  "..",
  ".planning",
  "phases",
  "04-assistente",
  "medicoes",
  "execucoes",
);

const MOTIVOS: readonly Motivo[] = [
  "sem_marcador",
  "marcador_inexistente",
  "citacao_forjada",
  "nao_sustenta",
  "duvida",
];

const MAX_POSICAO = 40;

export type ContagemPorMotivo = {
  produzidas: number;
  aceitas: number;
  descartadas: Record<Motivo, number>;
  razao: number | null;
};

export type RelatorioSp14 = {
  modelo: string | null;
  versao_instrucoes: string | null;
  acervo_identidade: string | null;
  /** Hash do glossário da expansão (04-38): fatias com glossários diferentes não se somam. */
  glossario_sha256?: string | null;
  /** Identidade do código e dos critérios da execução (04-38): fatias de versões diferentes não se somam. */
  git_sha?: string | null;
  produto_sujo?: boolean | null;
  criterios_sha256?: string | null;
  fatia: { inicio: number; fim: number } | null;
  ids: string[];
  total: ContagemPorMotivo;
  porCategoria: Record<string, ContagemPorMotivo>;
  alerta: { nao_sustenta_e_duvida_dominantes: boolean; citacao_forjada: number };
  abaixoDe090: boolean;
  recadoAoDono: string | null;
};

export type ResultadoParaContar = {
  id: string;
  categoria: string;
  resposta?: { afirmacoes: readonly { aceita: boolean; motivo: string | null }[] };
};

export type IdentidadeDaFatia = {
  modelo: string | null;
  versao_instrucoes: string | null;
  acervo_identidade: string | null;
  glossario_sha256?: string | null;
  git_sha?: string | null;
  produto_sujo?: boolean | null;
  criterios_sha256?: string | null;
  fatia: { inicio: number; fim: number } | null;
  ids: readonly string[];
};

export type SaidaSp14 = {
  codigo: 0 | 1 | 2;
  stdout?: string;
  stderr?: string;
  relatorio?: RelatorioSp14;
};

export type DependenciasSp14 = {
  ambiente?: Readonly<Record<string, string | undefined>>;
  raizDoProduto?: string;
  motor?: Motor;
  executarArnes?: (motor: Motor, opcoes: OpcoesDeExecucao) => Promise<SaidaDeExecucao>;
  criarMotor?: typeof criarMotorDoAssistenteDoProcesso;
};

function lerFlag(argumentos: readonly string[], nome: string): string | null {
  for (let i = 0; i < argumentos.length; i++) {
    const a = argumentos[i];
    if (typeof a !== "string") continue;
    if (a === nome) {
      const v = argumentos[i + 1];
      return typeof v === "string" && !v.startsWith("--") ? v : null;
    }
    if (a.startsWith(`${nome}=`)) return a.slice(nome.length + 1);
  }
  return null;
}

function lerTodos(argumentos: readonly string[], nome: string): string[] {
  const achados: string[] = [];
  for (let i = 0; i < argumentos.length; i++) {
    const a = argumentos[i];
    if (a === nome) {
      const v = argumentos[i + 1];
      if (typeof v === "string" && !v.startsWith("--")) {
        achados.push(v);
        i++;
      }
    }
  }
  return achados;
}

function vazia(): ContagemPorMotivo {
  return {
    produzidas: 0,
    aceitas: 0,
    descartadas: {
      sem_marcador: 0,
      marcador_inexistente: 0,
      citacao_forjada: 0,
      nao_sustenta: 0,
      duvida: 0,
    },
    razao: null,
  };
}

function somarAfirmacoes(
  c: ContagemPorMotivo,
  afirmacoes: readonly { aceita: boolean; motivo: string | null }[],
): void {
  for (const a of afirmacoes) {
    c.produzidas += 1;
    if (a.aceita) {
      c.aceitas += 1;
      continue;
    }
    if (a.motivo !== null && (MOTIVOS as readonly string[]).includes(a.motivo)) {
      c.descartadas[a.motivo as Motivo] += 1;
    }
  }
}

function fecharContagem(c: ContagemPorMotivo): void {
  c.razao = c.produzidas === 0 ? null : c.aceitas / c.produzidas;
}

function alertaDe(total: ContagemPorMotivo): RelatorioSp14["alerta"] {
  const d = total.descartadas;
  const dominantes = d.nao_sustenta + d.duvida;
  const outros = d.sem_marcador + d.marcador_inexistente + d.citacao_forjada;
  return {
    nao_sustenta_e_duvida_dominantes: dominantes > outros,
    citacao_forjada: d.citacao_forjada,
  };
}

function fecharRelatorio(
  total: ContagemPorMotivo,
  porCategoria: Record<string, ContagemPorMotivo>,
  id: IdentidadeDaFatia,
): RelatorioSp14 {
  fecharContagem(total);
  for (const c of Object.values(porCategoria)) fecharContagem(c);
  const abaixoDe090 = total.razao !== null && total.razao < 0.9;
  return {
    modelo: id.modelo,
    versao_instrucoes: id.versao_instrucoes,
    acervo_identidade: id.acervo_identidade,
    glossario_sha256: id.glossario_sha256 ?? null,
    git_sha: id.git_sha ?? null,
    produto_sujo: id.produto_sujo ?? null,
    criterios_sha256: id.criterios_sha256 ?? null,
    fatia: id.fatia,
    ids: [...id.ids],
    total,
    porCategoria,
    alerta: alertaDe(total),
    abaixoDe090,
    recadoAoDono: abaixoDe090 ? FRASE_AO_DONO : null,
  };
}

export function contarAceite(
  resultados: readonly ResultadoParaContar[],
  identidade: IdentidadeDaFatia,
): RelatorioSp14 {
  const total = vazia();
  const porCategoria: Record<string, ContagemPorMotivo> = {};
  for (const cat of CATEGORIAS) porCategoria[cat] = vazia();
  for (const r of resultados) {
    if (!porCategoria[r.categoria]) porCategoria[r.categoria] = vazia();
    const afirmacoes = r.resposta?.afirmacoes ?? [];
    somarAfirmacoes(total, afirmacoes);
    const daCat = porCategoria[r.categoria];
    if (daCat !== undefined) somarAfirmacoes(daCat, afirmacoes);
  }
  return fecharRelatorio(total, porCategoria, identidade);
}

function somarContagem(destino: ContagemPorMotivo, fonte: ContagemPorMotivo): void {
  destino.produzidas += fonte.produzidas;
  destino.aceitas += fonte.aceitas;
  for (const m of MOTIVOS) destino.descartadas[m] += fonte.descartadas[m];
}

export function somarRelatorios(
  relatorios: readonly RelatorioSp14[],
): RelatorioSp14 | { recusa: string } {
  const primeiro = relatorios[0];
  if (primeiro === undefined) return { recusa: "somar-vazio" };
  for (const r of relatorios.slice(1)) {
    if (r.modelo !== primeiro.modelo) return { recusa: "modelo-diferente" };
    if (r.versao_instrucoes !== primeiro.versao_instrucoes)
      return { recusa: "versao-de-instrucoes-diferente" };
    if (r.acervo_identidade !== primeiro.acervo_identidade)
      return { recusa: "identidade-do-acervo-diferente" };
    if ((r.glossario_sha256 ?? null) !== (primeiro.glossario_sha256 ?? null))
      return { recusa: "glossario-diferente" };
    if ((r.git_sha ?? null) !== (primeiro.git_sha ?? null)) return { recusa: "git-diferente" };
    if ((r.criterios_sha256 ?? null) !== (primeiro.criterios_sha256 ?? null))
      return { recusa: "criterios-diferentes" };
  }
  // Fatias distintas não se sobrepõem (04-38, Codex MEDIA): repetir nove vezes uma fatia com 100% e somar uma com 0% anunciaria 90%.
  // Pergunta contada duas vezes (mesma fatia repetida, intervalos que se cruzam, id duplicado dentro de um relatório) recusa a soma.
  if (relatorios.some((r) => r.produto_sujo === true)) return { recusa: "produto-sujo" };
  const jaContadas = new Set<string>();
  for (const r of relatorios) {
    for (const id of r.ids) {
      if (jaContadas.has(id)) return { recusa: "fatias-sobrepostas" };
      jaContadas.add(id);
    }
  }
  const total = vazia();
  const porCategoria: Record<string, ContagemPorMotivo> = {};
  for (const cat of CATEGORIAS) porCategoria[cat] = vazia();
  const ids: string[] = [];
  for (const r of relatorios) {
    somarContagem(total, r.total);
    ids.push(...r.ids);
    for (const [cat, c] of Object.entries(r.porCategoria)) {
      if (!porCategoria[cat]) porCategoria[cat] = vazia();
      const dest = porCategoria[cat];
      if (dest !== undefined) somarContagem(dest, c);
    }
  }
  return fecharRelatorio(total, porCategoria, {
    modelo: primeiro.modelo,
    versao_instrucoes: primeiro.versao_instrucoes,
    acervo_identidade: primeiro.acervo_identidade,
    glossario_sha256: primeiro.glossario_sha256 ?? null,
    git_sha: primeiro.git_sha ?? null,
    produto_sujo: false,
    criterios_sha256: primeiro.criterios_sha256 ?? null,
    fatia: null,
    ids,
  });
}

function lerFatia(
  bruto: string | null,
  maxPerguntas: number,
): { inicio: number; fim: number } | { recusa: string } {
  if (bruto === null || bruto === "") return { recusa: "fatia" };
  const m = /^([1-9]|[1-3][0-9]|40)-([1-9]|[1-3][0-9]|40)$/.exec(bruto);
  if (m === null || m[1] === undefined || m[2] === undefined) return { recusa: "fatia" };
  const inicio = Number(m[1]);
  const fim = Number(m[2]);
  if (inicio > fim) return { recusa: "fatia" };
  const n = fim - inicio + 1;
  if (n > 10 || n > maxPerguntas) return { recusa: "fatia" };
  if (fim > MAX_POSICAO) return { recusa: "fatia" };
  return { inicio, fim };
}

function recusa(motivo: string): SaidaSp14 {
  console.error(motivo);
  return { codigo: 2, stderr: motivo };
}

function gravarRelatorio(relatorio: RelatorioSp14, pasta: string, nome: string): SaidaSp14 {
  mkdirSync(pasta, { recursive: true });
  const destino = path.join(pasta, nome);
  writeFileSync(destino, `${JSON.stringify(relatorio)}\n`, { mode: 0o600 });
  const stdout = `arquivo=${destino}`;
  console.log(stdout);
  return { codigo: 0, stdout, relatorio };
}

function lerRelatorioDeArquivo(caminho: string): RelatorioSp14 | null {
  let bruto: unknown;
  try {
    bruto = JSON.parse(readFileSync(path.resolve(caminho), "utf8"));
  } catch {
    return null;
  }
  if (bruto === null || typeof bruto !== "object") return null;
  const r = bruto as RelatorioSp14;
  if (!Array.isArray(r.ids) || r.total === undefined) return null;
  return r;
}

function lerResultadosDeExecucao(caminho: string): {
  modelo: string | null;
  versao_instrucoes: string | null;
  acervo_identidade: string | null;
  glossario_sha256: string | null;
  git_sha: string | null;
  produto_sujo: boolean | null;
  criterios_sha256: string | null;
  resultados: ResultadoParaContar[];
} | null {
  let bruto: unknown;
  try {
    bruto = JSON.parse(readFileSync(caminho, "utf8"));
  } catch {
    return null;
  }
  if (bruto === null || typeof bruto !== "object") return null;
  const o = bruto as Record<string, unknown>;
  if (!Array.isArray(o.resultados)) return null;
  const resultados: ResultadoParaContar[] = [];
  for (const item of o.resultados) {
    if (item === null || typeof item !== "object") return null;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== "string" || typeof r.categoria !== "string") return null;
    resultados.push({
      id: r.id,
      categoria: r.categoria,
      resposta:
        r.resposta !== null && typeof r.resposta === "object"
          ? {
              afirmacoes: Array.isArray((r.resposta as { afirmacoes?: unknown }).afirmacoes)
                ? (r.resposta as { afirmacoes: { aceita: boolean; motivo: string | null }[] })
                    .afirmacoes
                : [],
            }
          : undefined,
    });
  }
  return {
    modelo: typeof o.modelo === "string" ? o.modelo : null,
    versao_instrucoes: typeof o.versao_instrucoes === "string" ? o.versao_instrucoes : null,
    acervo_identidade: typeof o.acervo_identidade === "string" ? o.acervo_identidade : null,
    glossario_sha256: typeof o.glossario_sha256 === "string" ? o.glossario_sha256 : null,
    git_sha: typeof o.git_sha === "string" ? o.git_sha : null,
    produto_sujo: typeof o.produto_sujo === "boolean" ? o.produto_sujo : null,
    criterios_sha256: typeof o.criterios_sha256 === "string" ? o.criterios_sha256 : null,
    resultados,
  };
}

/** O glossário e o sha256 dos MESMOS bytes lidos (o hash que o atestado do arnês exige com a expansão ligada). */
function carregarGlossario(caminho: string): { glossario: Glossario; sha256: string } | null {
  try {
    const texto = readFileSync(caminho, "utf8");
    return {
      glossario: new Map(
        interpretarGlossarioYaml(texto).entradas.map((e) => [e.pt, [...e.en]] as const),
      ),
      sha256: createHash("sha256").update(texto).digest("hex"),
    };
  } catch {
    return null;
  }
}

/** Algum ancestral é repositório git (pasta ou arquivo `.git`): texto de pergunta não vai para dentro de repositório. */
function dentroDeRepositorio(absoluto: string): boolean {
  let pasta = absoluto;
  for (;;) {
    if (existsSync(path.join(pasta, ".git"))) return true;
    const pai = path.dirname(pasta);
    if (pai === pasta) return false;
    pasta = pai;
  }
}

export async function executar(
  argumentos: readonly string[],
  opcoes: DependenciasSp14 = {},
): Promise<SaidaSp14> {
  const ambiente = opcoes.ambiente ?? process.env;
  const autorizacao = exigirAutorizacaoDeSpike({ ambiente, argumentos });
  if (!autorizacao.ok) {
    console.error(autorizacao.motivo);
    return { codigo: 2, stderr: autorizacao.motivo };
  }

  const raiz = opcoes.raizDoProduto ?? RAIZ_DO_PRODUTO;
  const caminhoSaida = path.resolve(lerFlag(argumentos, "--saida") ?? SAIDA_PADRAO);
  if (saidaDentroDoProduto(caminhoSaida, raiz)) {
    return recusa("RECUSADO: saida dentro do produto");
  }

  const arquivosSomar = lerTodos(argumentos, "--somar");
  if (arquivosSomar.length > 0) {
    const lidos: RelatorioSp14[] = [];
    for (const a of arquivosSomar) {
      const r = lerRelatorioDeArquivo(a);
      if (r === null) return recusa("RECUSADO: fatia-ilegivel");
      lidos.push(r);
    }
    const soma = somarRelatorios(lidos);
    if ("recusa" in soma) return recusa(`RECUSADO: ${soma.recusa}`);
    return gravarRelatorio(soma, caminhoSaida, `sp14-soma-${Date.now()}.json`);
  }

  if (autorizacao.grupo !== "aberto") {
    return recusa("RECUSADO: grupo-aberto-ausente");
  }

  const fatia = lerFatia(lerFlag(argumentos, "--fatia"), autorizacao.maxPerguntas);
  if ("recusa" in fatia) return recusa("RECUSADO: fatia");

  const caminhoPerguntas = lerFlag(argumentos, "--perguntas");
  if (caminhoPerguntas === null || caminhoPerguntas === "") {
    console.error(USO);
    return { codigo: 2, stderr: USO };
  }

  let bytes: string;
  try {
    bytes = readFileSync(path.resolve(caminhoPerguntas), "utf8");
  } catch {
    console.error("REPROVADO arquivo: ilegível");
    return { codigo: 1, stderr: "REPROVADO arquivo: ilegível" };
  }
  const lidas = carregarPerguntas(bytes);
  if (!lidas.ok) {
    const msg = lidas.linhas[0] ?? "REPROVADO arquivo";
    console.error(msg);
    return { codigo: 1, stderr: msg };
  }
  const abertas = lidas.perguntas.filter((p) => p.grupo === "aberto");
  const amostra = abertas.slice(fatia.inicio - 1, fatia.fim);
  if (amostra.length === 0) return recusa("RECUSADO: amostra-vazia");

  mkdirSync(caminhoSaida, { recursive: true });
  const caminhoCriterios = path.resolve(lerFlag(argumentos, "--criterios") ?? CRITERIOS_PADRAO);
  const executarArnes = opcoes.executarArnes ?? executarArnesPadrao;

  // As perguntas da fatia (TEXTO de gabarito privado) vão a um arquivo temporário 0600 numa pasta 0700 fora de repositório e fora da pasta de
  // contagens, e saem em `finally` (sucesso, falha ou exceção). O único arquivo que este script deixa para trás são os JSON de contagens.
  let pastaPrivada: string | null = null;
  let fechar: (() => Promise<boolean>) | undefined;
  let saidaArnes: SaidaDeExecucao;
  try {
    // Caminho FÍSICO (`TMPDIR` pode ser um elo para dentro do produto): a conferência de ancestrais e a gravação usam o resolvido.
    const criada = mkdtempSync(path.join(tmpdir(), "sp14-priv-"));
    pastaPrivada = criada;
    const pasta = realpathSync.native(criada);
    if (dentroDeRepositorio(pasta)) return recusa("RECUSADO: pasta-privada-dentro-de-repositorio");
    const arquivoFatia = path.join(pasta, "perguntas-fatia.yaml");
    writeFileSync(
      arquivoFatia,
      yamlStringify({
        versao_formato: 1,
        perguntas: amostra.map((p) => ({
          id: p.id,
          pergunta: p.pergunta,
          tem_resposta: p.tem_resposta,
          fontes_esperadas: [...p.fontes_esperadas],
          grupo: p.grupo,
          categoria: p.categoria,
        })),
      }),
      { mode: 0o600 },
    );

    let motor = opcoes.motor;
    let acervoIdentidade: (() => Promise<string>) | undefined;
    let glossarioSha256: string | undefined;
    const carregado =
      motor === undefined || motor.expansao === "ligada"
        ? carregarGlossario(lerFlag(argumentos, "--glossario") ?? GLOSSARIO_PADRAO)
        : null;
    if ((motor === undefined || motor.expansao === "ligada") && carregado === null) {
      console.error("REPROVADO glossário: ilegível ou fora do contrato");
      return { codigo: 1, stderr: "REPROVADO glossário: ilegível ou fora do contrato" };
    }
    if (carregado !== null && (motor === undefined || motor.expansao === "ligada"))
      glossarioSha256 = carregado.sha256;
    if (motor === undefined) {
      // URL, chave e modelo do motor vêm da AUTORIZAÇÃO da guarda; o ambiente só empresta o que a autorização não cobre.
      const configurada = configuracaoDaAutorizacao(autorizacao, ambiente);
      if (!configurada.ok) return recusa(configurada.motivo);
      const criar = opcoes.criarMotor ?? criarMotorDoAssistenteDoProcesso;
      const aberto = criar({
        glossario: (carregado as NonNullable<typeof carregado>).glossario,
        prazoDeFecharMs: 10_000,
        ambiente: configurada.ambiente,
      });
      motor = aberto.motor;
      fechar = aberto.fechar;
      acervoIdentidade = aberto.acervoIdentidade;
    }

    saidaArnes = await executarArnes(motor, {
      perguntas: arquivoFatia,
      criterios: caminhoCriterios,
      saida: caminhoSaida,
      raizDoProduto: raiz,
      ...(acervoIdentidade === undefined ? {} : { acervoIdentidade }),
      ...(glossarioSha256 === undefined ? {} : { glossarioSha256 }),
    });
  } finally {
    if (fechar !== undefined) await fechar();
    if (pastaPrivada !== null) rmSync(pastaPrivada, { recursive: true, force: true });
  }

  if (saidaArnes.codigo !== 0 || saidaArnes.arquivo === undefined) {
    const msg = saidaArnes.linhas[0] ?? "FALHA: execucao do arnes";
    console.error(msg);
    return { codigo: saidaArnes.codigo === 2 ? 2 : 1, stderr: msg };
  }

  const lido = lerResultadosDeExecucao(saidaArnes.arquivo);
  if (lido === null) return recusa("RECUSADO: execucao-ilegivel");

  const relatorio = contarAceite(lido.resultados, {
    modelo: lido.modelo,
    versao_instrucoes: lido.versao_instrucoes,
    acervo_identidade: lido.acervo_identidade,
    glossario_sha256: lido.glossario_sha256,
    git_sha: lido.git_sha,
    produto_sujo: lido.produto_sujo,
    criterios_sha256: lido.criterios_sha256,
    fatia,
    ids: amostra.map((p) => p.id),
  });
  return gravarRelatorio(
    relatorio,
    caminhoSaida,
    `sp14-${fatia.inicio}-${fatia.fim}-${Date.now()}.json`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  executar(process.argv.slice(2)).then(
    (s) => {
      process.exitCode = s.codigo;
    },
    () => {
      console.error("FALHA: erro inesperado da medicao (detalhe omitido de proposito)");
      process.exitCode = 1;
    },
  );
}
