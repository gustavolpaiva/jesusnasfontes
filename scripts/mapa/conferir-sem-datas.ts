// Conferência de MAPA-11 (plano 03-50, D-08, Pitfall 2): nenhum valor de data do Theographic chega a uma coluna de
// `acervo.mapa_*` nem à saída das consultas das telas. O derivador (03-09) trava a ENTRADA por lista de permissões; esta
// conferência prova a SAÍDA: extrai dos brutos os valores dos 14 campos de data (e de `modified` e `createdTime`) e procura
// cada um, como token delimitado, em todas as colunas do catálogo e no JSON das três consultas.
//
// Limite declarado: valor com menos de 4 caracteres (por exemplo `30`) é ambíguo com contagem e não entra no conjunto; a
// prova cobre os valores de 4 ou mais caracteres, incluindo os negativos e os formatos de data. Valor booleano (`rangeFlag`)
// também fica fora. A forma absoluta de um negativo (`4003` de `-4003`, "4003 a.C.") NÃO entra: medida nos dados reais, ela
// colide com o número de 4 dígitos do fim dos ids (`herod_1217`) e acusaria o id de um nó. Coluna `uuid` não é varrida: o tipo
// só guarda 32 dígitos hexadecimais e os grupos de 4 dígitos de um identificador gerado colidem por acaso com os anos de 4 dígitos.
//
// Saída SÓ com tabela, coluna, nome de campo e contagem, nunca o valor. Código de saída: 0 limpo, 1 achou, 2 INDETERMINADO
// (sem bruto, sem banco, banco vazio, ambiente trocado, instrumento sem controle: nunca "limpo").
//
//   pnpm -C <produto> exec tsx scripts/mapa/conferir-sem-datas.ts --banco local|neon

import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import pg from "pg";
import { urlDoPapel } from "../../src/db/url";
import { CAMPOS_PROIBIDOS, lerTabelas, type TabelasTheographic } from "./derivar-theographic";
import { caminhoDoBruto, PASTA_BRUTO } from "./origens";

/** Menor tamanho de valor que entra no conjunto de canários. */
export const COMPRIMENTO_MINIMO = 4;

/** Valor de data (como texto) → os campos do bruto de onde veio. Nunca é impresso. */
export type Canarios = ReadonlyMap<string, readonly string[]>;

const TABELAS_DO_BRUTO = ["books", "events", "people", "places", "verses"] as const;

/**
 * Os valores dos 14 campos de data, de `modified` e de `createdTime` (de cada registro e de `fields`) com 4 ou mais
 * caracteres. Número vira o texto que o JSON tem (`-4003`, `30.41101`); booleano e vazio ficam fora.
 */
export function valoresDeData(tabelas: TabelasTheographic): Canarios {
  const mapa = new Map<string, Set<string>>();
  const juntar = (valor: unknown, rotulo: string): void => {
    if (typeof valor !== "string" && typeof valor !== "number") return;
    const texto = String(valor);
    if (texto.length < COMPRIMENTO_MINIMO) return;
    const campos = mapa.get(texto) ?? new Set<string>();
    campos.add(rotulo);
    mapa.set(texto, campos);
  };
  for (const campo of CAMPOS_PROIBIDOS) {
    const [tabela, nome] = campo.split(".") as [keyof TabelasTheographic, string];
    for (const registro of tabelas[tabela]) juntar(registro.fields[nome], campo);
  }
  for (const tabela of TABELAS_DO_BRUTO) {
    for (const registro of tabelas[tabela]) {
      juntar(registro.fields.modified, `${tabela}.modified`);
      juntar(registro.createdTime, `${tabela}.createdTime`);
    }
  }
  return new Map([...mapa].map(([valor, campos]) => [valor, [...campos].sort()]));
}

// ───────────────────────── a procura em texto ─────────────────────────

/** Uma execução de letras e dígitos com separadores internos de data, hora e número (`0030-04-04`, `30.41101`, `130Y`). */
const RE_EXECUCAO = /[A-Za-z0-9]+(?:[.:+,-][A-Za-z0-9]+)*/g;

/**
 * Quais canários aparecem em `texto` como TOKEN DELIMITADO: o valor inteiro, sem letra nem dígito colado antes ou depois,
 * com o sinal negativo quando o texto o traz. A parte numérica solta depois de um ponto ou vírgula entre dígitos
 * (`31.1450`, uma coordenada) não vale como token, para uma coordenada não ser lida como ano; o inteiro antes do ponto
 * (`1450.5`) vale, e uma data de mais de uma parte depois de um ponto (`1.0030-04-04`) também. Devolve os VALORES achados (a chamada decide
 * mostrar só os campos, nunca o valor).
 */
export function acharCanarios(texto: string, canarios: Canarios): string[] {
  const achados = new Set<string>();
  for (const m of texto.matchAll(RE_EXECUCAO)) {
    const execucao = m[0];
    if (!/\d/.test(execucao)) continue;
    const inicio = m.index ?? 0;
    const partes = execucao.split(/([.:+,-])/);
    for (let i = 0; i < partes.length; i += 2) {
      const separadorAntes = i === 0 ? (texto[inicio - 1] ?? "") : (partes[i - 1] ?? "");
      const parteAntes = i === 0 ? "" : (partes[i - 2] ?? "");
      const parteDestaVez = partes[i] ?? "";
      const decimal =
        (separadorAntes === "." || separadorAntes === ",") &&
        /\d$/.test(parteAntes) &&
        /^\d/.test(parteDestaVez);
      const negativo = separadorAntes === "-";
      for (let j = i; j < partes.length; j += 2) {
        // Depois de ponto ou vírgula entre dígitos só a parte numérica solta é descartada (coordenada); uma data de mais de uma parte (`0030-04-04`) nunca é coordenada.
        if (decimal && j === i) continue;
        const candidato = partes.slice(i, j + 1).join("");
        if (canarios.has(candidato)) achados.add(candidato);
        if (negativo && canarios.has(`-${candidato}`)) achados.add(`-${candidato}`);
      }
    }
  }
  return [...achados];
}

/** Os campos do bruto de onde vieram os valores achados (ordenados, sem repetição). Nunca o valor. */
export function camposDosAchados(valores: readonly string[], canarios: Canarios): string[] {
  return [...new Set(valores.flatMap((v) => canarios.get(v) ?? []))].sort();
}

// ───────────────────────── as colunas do catálogo ─────────────────────────

export type AchadoDeColuna = { tabela: string; coluna: string; campos: string[]; valores: number };

export type VarreduraDeColunas = {
  tabelas: number;
  colunas: number;
  /** As colunas `uuid` que não foram lidas (ver o cabeçalho). */
  colunasUuid: string[];
  achados: AchadoDeColuna[];
};

const entre = (nome: string): string => `"${nome.replaceAll('"', '""')}"`;

/**
 * Varre TODAS as colunas de TODAS as tabelas `acervo.mapa_*` (pelo catálogo do Postgres, não por lista fixa): o valor de
 * cada linha, como texto, procurado pelos canários. Coluna sem privilégio de leitura derruba a varredura (INDETERMINADO),
 * nunca é pulada em silêncio.
 */
export async function varrerColunas(
  cliente: pg.Client,
  canarios: Canarios,
): Promise<VarreduraDeColunas> {
  const catalogo = await cliente.query<{ tabela: string; coluna: string; tipo: string }>(
    `select c.relname as tabela, a.attname as coluna, format_type(a.atttypid, a.atttypmod) as tipo
       from pg_attribute a
       join pg_class c on c.oid = a.attrelid
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'acervo' and c.relname like 'mapa\\_%' and c.relkind in ('r', 'p')
        and a.attnum > 0 and not a.attisdropped
      order by c.relname, a.attnum`,
  );
  const achados: AchadoDeColuna[] = [];
  const colunasUuid: string[] = [];
  for (const { tabela, coluna, tipo } of catalogo.rows) {
    if (tipo === "uuid") {
      colunasUuid.push(`${tabela}.${coluna}`);
      continue;
    }
    const lidas = await cliente.query<{ v: string }>(
      `select distinct (${entre(coluna)})::text as v from acervo.${entre(tabela)} where ${entre(coluna)} is not null`,
    );
    const valoresAchados = new Set<string>();
    let colunasComAchado = 0;
    for (const { v } of lidas.rows) {
      const nesta = acharCanarios(v, canarios);
      if (nesta.length > 0) colunasComAchado++;
      for (const a of nesta) valoresAchados.add(a);
    }
    if (valoresAchados.size > 0)
      achados.push({
        tabela,
        coluna,
        campos: camposDosAchados([...valoresAchados], canarios),
        valores: colunasComAchado,
      });
  }
  return {
    tabelas: new Set(catalogo.rows.map((l) => l.tabela)).size,
    colunas: catalogo.rows.length,
    colunasUuid,
    achados,
  };
}

// ───────────────────────── a saída das consultas ─────────────────────────

/** As três consultas das telas, como o aplicativo as usa (injetadas: o chamador carrega o módulo com o ambiente certo). */
export type ConsultasDoMapa = {
  ligacoesDaPassagem: (a: {
    inicio: number;
    fim: number;
    grupo?: "paralelas" | "referenciasCruzadas" | "pessoas" | "lugares" | "temas" | "fontes";
    ate?: number;
  }) => Promise<{ total: number; grupos: Record<string, { total: number } | undefined> }>;
  entornoDoNo: (a: { tipo: string; id: string; ate?: number }) => Promise<unknown>;
  listarNosParaExplorar: (tipo: string) => Promise<unknown>;
};

export type AlvosDasConsultas = {
  pessoas: string[];
  lugares: string[];
  passagens: { inicio: number; fim: number }[];
};

/**
 * Os nós e as Passagens que a conferência visita: todas as Pessoas e Lugares carregados, e toda Passagem que leva Ligação de
 * Pessoa, de Lugar ou de evento, mais os versículos dos eventos (os eventos aparecem pelo título nas Paralelas).
 */
export async function alvosDasConsultas(cliente: pg.Client): Promise<AlvosDasConsultas> {
  const pessoas = await cliente.query<{ id: string }>(
    "select id from acervo.mapa_pessoa order by id",
  );
  const lugares = await cliente.query<{ id: string }>(
    "select id from acervo.mapa_lugar order by id",
  );
  const passagens = await cliente.query<{ inicio: number; fim: number }>(
    `select a_inicio as inicio, a_fim as fim from acervo.mapa_ligacao
      where tipo in ('pessoa', 'lugar') or evento_id is not null
     union
     select versiculo_id, versiculo_id from acervo.mapa_evento_versiculo
     order by 1, 2`,
  );
  return {
    pessoas: pessoas.rows.map((l) => l.id),
    lugares: lugares.rows.map((l) => l.id),
    passagens: passagens.rows.map((l) => ({ inicio: Number(l.inicio), fim: Number(l.fim) })),
  };
}

export type AchadoDeConsulta = { consulta: string; alvos: number; campos: string[] };

export type VarreduraDeConsultas = { chamadas: number; achados: AchadoDeConsulta[] };

async function emParalelo<T>(itens: readonly T[], limite: number, fn: (i: T) => Promise<void>) {
  let proximo = 0;
  const trabalhador = async (): Promise<void> => {
    for (let i = proximo++; i < itens.length; i = proximo++) await fn(itens[i] as T);
  };
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, trabalhador));
}

/**
 * Chama as três consultas para todos os alvos e procura os canários no JSON serializado. Para cada Passagem com grupo maior
 * que a primeira página, pede também a página do grupo (a serialização do grupo expandido é outro caminho de saída).
 */
export async function varrerConsultas(
  consultas: ConsultasDoMapa,
  alvos: AlvosDasConsultas,
  canarios: Canarios,
): Promise<VarreduraDeConsultas> {
  const porConsulta = new Map<string, { alvos: Set<string>; valores: Set<string> }>();
  let chamadas = 0;
  const conferir = (consulta: string, alvo: string, saida: unknown): void => {
    chamadas++;
    const achados = acharCanarios(JSON.stringify(saida) ?? "", canarios);
    if (achados.length === 0) return;
    const dela = porConsulta.get(consulta) ?? { alvos: new Set(), valores: new Set() };
    dela.alvos.add(alvo);
    for (const a of achados) dela.valores.add(a);
    porConsulta.set(consulta, dela);
  };

  for (const tipo of ["pessoa", "lugar", "tema"]) {
    conferir("listarNosParaExplorar", tipo, await consultas.listarNosParaExplorar(tipo));
  }
  await emParalelo(alvos.pessoas, 8, async (id) =>
    conferir("entornoDoNo", `pessoa:${id}`, await consultas.entornoDoNo({ tipo: "pessoa", id })),
  );
  await emParalelo(alvos.lugares, 8, async (id) =>
    conferir("entornoDoNo", `lugar:${id}`, await consultas.entornoDoNo({ tipo: "lugar", id })),
  );
  await emParalelo(alvos.passagens, 8, async ({ inicio, fim }) => {
    const alvo = `${inicio}-${fim}`;
    const painel = await consultas.ligacoesDaPassagem({ inicio, fim });
    conferir("ligacoesDaPassagem", alvo, painel);
    for (const [grupo, g] of Object.entries(painel.grupos)) {
      if (g === undefined || g.total <= 5) continue;
      conferir(
        "ligacoesDaPassagem",
        alvo,
        await consultas.ligacoesDaPassagem({
          inicio,
          fim,
          grupo: grupo as "paralelas" | "referenciasCruzadas" | "pessoas" | "lugares" | "temas",
        }),
      );
    }
  });

  return {
    chamadas,
    achados: [...porConsulta]
      .map(([consulta, { alvos: quais, valores }]) => ({
        consulta,
        alvos: quais.size,
        campos: camposDosAchados([...valores], canarios),
      }))
      .sort((a, b) => a.consulta.localeCompare(b.consulta)),
  };
}

// ───────────────────────── o bruto real ─────────────────────────

/** Lê os cinco brutos do Theographic em `data/raw/mapa/theographic/`; falha de leitura é INDETERMINADO. */
export function lerBrutoReal(pastaBruto: string = PASTA_BRUTO): TabelasTheographic {
  const nomes = TABELAS_DO_BRUTO.map((t) => `${t}.json`);
  return lerTabelas(
    nomes.map((nome) => ({
      nome,
      sha256: "",
      conteudo: readFileSync(caminhoDoBruto(pastaBruto, "theographic", nome)),
    })),
  );
}

// ───────────────────────── a linha de comando ─────────────────────────

const INDETERMINADO = 2;

export class Indeterminado extends Error {}

/** O instrumento enxerga? Um canário colocado entre texto qualquer tem de ser achado (controle positivo em cada execução). */
export function controlePositivo(canarios: Canarios): void {
  const amostra = [...canarios.keys()].slice(0, 25);
  for (const valor of amostra) {
    for (const texto of [
      `nome ${valor} fim`,
      `"${valor}"`,
      `(${valor}).`,
      `aria-label="x ${valor}"`,
    ]) {
      if (!acharCanarios(texto, canarios).includes(valor))
        throw new Indeterminado("o instrumento não enxerga um canário colocado de propósito");
    }
  }
  if (acharCanarios("Mc 11:1-5 e 41011001 e 31.7685 e 12345", canarios).length > 0)
    throw new Indeterminado("o instrumento acusa texto sem data (controle negativo)");
}

export type Opcoes = { banco: "local" | "neon" };

export function lerOpcoes(argumentos: readonly string[]): Opcoes {
  const i = argumentos.indexOf("--banco");
  const valor = i >= 0 ? argumentos[i + 1] : undefined;
  if (argumentos.length !== 2 || (valor !== "local" && valor !== "neon"))
    throw new Indeterminado("Uso: conferir-sem-datas --banco local|neon");
  return { banco: valor };
}

/** O destino do ambiente tem de ser o que a flag diz: `local` só no contêiner de teste, `neon` só fora dele. */
export function conferirDestino(banco: "local" | "neon", env: Record<string, string | undefined>) {
  const host = (env.NEON_HOST ?? "").split(":")[0] ?? "";
  const ehLocal = host === "127.0.0.1" || host === "localhost";
  if (banco === "local" && !ehLocal)
    throw new Indeterminado("--banco local, mas o ambiente não aponta para o banco local de teste");
  if (banco === "neon" && ehLocal)
    throw new Indeterminado("--banco neon, mas o ambiente aponta para o banco local");
  if (banco === "neon" && env.ALVO_BANCO !== undefined && env.ALVO_BANCO !== "neon")
    throw new Indeterminado("--banco neon, mas ALVO_BANCO do ambiente não é neon");
}

export async function conferir(opcoes: Opcoes, escrever: (l: string) => void): Promise<number> {
  conferirDestino(opcoes.banco, process.env);
  let tabelas: TabelasTheographic;
  try {
    tabelas = lerBrutoReal();
  } catch {
    throw new Indeterminado(
      "sem o bruto real do Theographic em data/raw/mapa/theographic (rode mapa:baixar)",
    );
  }
  const canarios = valoresDeData(tabelas);
  if (canarios.size === 0)
    throw new Indeterminado("nenhum valor de data no bruto (conjunto vazio)");
  controlePositivo(canarios);
  escrever(
    `canários: ${canarios.size} valores de 4 ou mais caracteres, de ${tabelas.verses.length} versículos`,
  );

  const cliente = new pg.Client({ connectionString: urlDoPapel("carga", { agrupada: false }) });
  try {
    await cliente.connect();
  } catch {
    throw new Indeterminado("não foi possível conectar ao banco");
  }
  try {
    const alvos = await alvosDasConsultas(cliente);
    if (alvos.pessoas.length === 0 || alvos.lugares.length === 0 || alvos.passagens.length === 0)
      throw new Indeterminado(
        "o banco não tem Pessoas, Lugares e Passagens carregados (banco vazio não é limpo)",
      );
    const colunas = await varrerColunas(cliente, canarios);
    escrever(
      `colunas: ${colunas.tabelas} tabelas acervo.mapa_*, ${colunas.colunas - colunas.colunasUuid.length} colunas varridas, ${colunas.colunasUuid.length} uuid fora (${colunas.colunasUuid.join(", ")})`,
    );
    for (const a of colunas.achados)
      escrever(
        `ACHOU coluna acervo.${a.tabela}.${a.coluna} (${a.valores} valor(es)) campos: ${a.campos.join(", ")}`,
      );

    const modulo = (await import("../../src/modules/mapa/consultas")) as unknown as ConsultasDoMapa;
    const consultas = await varrerConsultas(modulo, alvos, canarios);
    escrever(
      `consultas: ${alvos.pessoas.length} Pessoas, ${alvos.lugares.length} Lugares, ${alvos.passagens.length} Passagens, ${consultas.chamadas} chamadas`,
    );
    for (const a of consultas.achados)
      escrever(`ACHOU consulta ${a.consulta} (${a.alvos} alvo(s)) campos: ${a.campos.join(", ")}`);
    return colunas.achados.length + consultas.achados.length > 0 ? 1 : 0;
  } finally {
    await cliente.end().catch(() => {});
    await (await import("../../src/db/cliente"))
      .obterPool()
      .end()
      .catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  Promise.resolve()
    .then(() => conferir(lerOpcoes(process.argv.slice(2)), (l) => console.log(l)))
    .then(
      (codigo) => {
        console.log(
          codigo === 0
            ? "conferir-sem-datas: LIMPO (nenhum valor de data do Theographic em coluna nem em consulta)"
            : "conferir-sem-datas: ACHOU valor de data (ver as linhas ACHOU acima)",
        );
        process.exit(codigo);
      },
      (erro) => {
        // Só erro nosso mostra texto; o resto vai com a classe (a URL do banco é segredo).
        console.error(
          erro instanceof Indeterminado
            ? `conferir-sem-datas: INDETERMINADO: ${erro.message}`
            : `conferir-sem-datas: INDETERMINADO: falha inesperada (${erro instanceof Error ? erro.constructor.name : typeof erro})`,
        );
        process.exit(INDETERMINADO);
      },
    );
}

// Ponto de referência para o nome do arquivo no relatório.
export const NOME_DO_ARQUIVO = path.basename(import.meta.url);
