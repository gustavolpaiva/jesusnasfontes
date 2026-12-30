// Validação sem banco. Mensagens próprias nunca incluem texto das notas nem erros brutos de leitura.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "yaml";
import { itensDaFicha } from "../../src/modules/acervo/hash-ficha";
import {
  interpretarDerivado,
  interpretarFichaYaml,
  normalizarEspaco,
} from "../../src/modules/acervo/schemas";
import { parsearReferencia } from "../../src/modules/referencias/parser";
import {
  esquemaNotasDoTema,
  esquemaTemas,
  hashDaNota,
  type NotasDoTemaArquivo,
  TETO_DE_NOTAS,
  type TemasDoArquivo,
} from "../../src/modules/temas/esquema";
import { ehTemaPublico } from "../../src/modules/temas/publicos";
import { lerPasta } from "../content/esquema";

export class ErroTemas extends Error {}
export const RAIZ_PADRAO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export type DadosTemas = { temas: TemasDoArquivo; arquivos: NotasDoTemaArquivo[] };
export type ContextoTemas = {
  estudos: ReadonlySet<string>;
  vocabulario: readonly { id: string; nome_pt: string }[];
  ficha: (slug: string, item: string) => Promise<boolean>;
  paragrafo: (fonte: string, ref: string) => Promise<string | undefined>;
};

/** Um único intervalo, como exigem as colunas de início e fim do banco. */
export function intervaloDe(referencia: string) {
  try {
    const intervalos = parsearReferencia(referencia);
    if (intervalos.length === 1 && intervalos[0]) return intervalos[0];
  } catch {
    // O erro do parser contém a entrada; a saída pública usa somente esta mensagem constante.
  }
  throw new ErroTemas("referência inválida: esperado um intervalo bíblico");
}

/** Repete a forma também na entrada programática da carga, antes de abrir conexão. */
export function conferirForma(dados: DadosTemas): DadosTemas {
  const t = esquemaTemas.safeParse(dados.temas);
  const arquivos = dados.arquivos.map((a) => esquemaNotasDoTema.safeParse(a));
  if (!t.success || arquivos.some((a) => !a.success))
    throw new ErroTemas("arquivos de Temas fora do contrato de forma");
  const resultado = {
    temas: t.data,
    arquivos: arquivos.map((a) => {
      if (!a.success) throw new ErroTemas("arquivo de notas inválido");
      return a.data;
    }),
  };
  if (resultado.arquivos.reduce((n, a) => n + a.notas.length, 0) > TETO_DE_NOTAS)
    throw new ErroTemas(`teto excedido: no máximo ${TETO_DE_NOTAS} notas no total`);
  const ids = new Set<string>();
  const temasComNotas = new Set<string>();
  for (const tema of resultado.temas)
    if (!ehTemaPublico(tema.id)) throw new ErroTemas("Tema fora da lista de públicos");
  for (const a of resultado.arquivos) {
    if (!resultado.temas.some((t) => t.id === a.tema))
      throw new ErroTemas("Tema das notas inexistente");
    if (temasComNotas.has(a.tema))
      throw new ErroTemas("mais de um arquivo de notas para o mesmo Tema");
    temasComNotas.add(a.tema);
    for (const n of a.notas) {
      if (ids.has(n.id)) throw new ErroTemas("id de nota repetido entre arquivos");
      ids.add(n.id);
      intervaloDe(n.versiculo);
      for (const c of n.citacoes) if (c.alvo === "passagem") intervaloDe(c.referencia);
    }
  }
  return resultado;
}

export async function validarDados(
  dados: DadosTemas,
  contexto: ContextoTemas,
): Promise<DadosTemas> {
  const resultado = conferirForma(dados);
  for (const t of resultado.temas) {
    if (!contexto.vocabulario.some((v) => v.id === t.id && v.nome_pt === t.nome))
      throw new ErroTemas("identidade do Tema diverge do vocabulário do Mapa");
    for (const slug of t.estudos)
      if (!contexto.estudos.has(slug))
        throw new ErroTemas("Estudo do Tema inexistente no conteúdo");
  }
  for (const a of resultado.arquivos)
    for (const n of a.notas)
      for (const c of n.citacoes) {
        if (c.alvo === "ficha" && !(await contexto.ficha(c.ficha, c.item)))
          throw new ErroTemas(`Citação de ficha ou item inexistente: ${n.id}`);
        if (c.alvo === "paragrafo") {
          const texto = await contexto.paragrafo(c.fonte, c.ref);
          if (texto === undefined || !normalizarEspaco(texto).includes(normalizarEspaco(c.trecho)))
            throw new ErroTemas(`Citação sem parágrafo ou trecho literal: ${n.id}`);
        }
      }
  return resultado;
}

async function yaml(arquivo: string): Promise<unknown> {
  try {
    return parse(await readFile(arquivo, "utf8"));
  } catch {
    throw new ErroTemas("arquivo YAML ausente ou ilegível");
  }
}

export async function lerTemas(raiz = RAIZ_PADRAO): Promise<DadosTemas> {
  const temas = await yaml(path.join(raiz, "content/temas/temas.yaml"));
  const pasta = path.join(raiz, "data/temas-ia");
  let nomes: string[];
  try {
    nomes = await readdir(pasta);
  } catch (erro) {
    if ((erro as NodeJS.ErrnoException).code !== "ENOENT")
      throw new ErroTemas("pasta de notas ilegível");
    nomes = [];
  }
  const arquivos = await Promise.all(
    nomes
      .filter((n) => n.endsWith(".yaml"))
      .sort()
      .map((n) => yaml(path.join(pasta, n))),
  );
  const dados = conferirForma({ temas, arquivos } as DadosTemas);
  let conteudo: Awaited<ReturnType<typeof lerPasta>>;
  let vocabulario: ContextoTemas["vocabulario"];
  try {
    conteudo = await lerPasta(path.join(raiz, "content"));
    const v = (await yaml(path.join(raiz, "data/mapa-ia/temas-vocabulario.yaml"))) as {
      temas: ContextoTemas["vocabulario"];
    };
    if (!Array.isArray(v?.temas)) throw new Error();
    vocabulario = v.temas;
  } catch {
    throw new ErroTemas("conteúdo ou vocabulário do Mapa inválido");
  }
  return validarDados(dados, {
    estudos: new Set(conteudo.estudos.map((e) => e.frontMatter.slug)),
    vocabulario,
    ficha: async (slug, item) => {
      try {
        const f = interpretarFichaYaml(
          await readFile(path.join(raiz, "data/acervo-ia/fichas", `${slug}.yaml`), "utf8"),
          slug,
        );
        return f.slug === slug && itensDaFicha(f).some((i) => i.id === `${slug}/${item}`);
      } catch {
        return false;
      }
    },
    paragrafo: async (fonte, ref) => {
      try {
        const d = interpretarDerivado(
          JSON.parse(
            await readFile(path.join(raiz, "data/acervo-derivados", `${fonte}.json`), "utf8"),
          ),
          fonte,
        );
        return d.slug === fonte
          ? d.secoes.flatMap((s) => s.paragrafos).find((p) => p.ref === ref)?.texto
          : undefined;
      } catch {
        return undefined;
      }
    },
  });
}

export function raizDosArgumentos(args: string[]): string {
  if (args.some((a, i) => a !== "--hash" && a !== "--dir" && args[i - 1] !== "--dir"))
    throw new ErroTemas("uso: [--dir <raiz>] [--hash]");
  const i = args.indexOf("--dir");
  if (i < 0) return RAIZ_PADRAO;
  if (!args[i + 1] || args[i + 1]?.startsWith("--")) throw new ErroTemas("--dir exige uma raiz");
  return path.resolve(args[i + 1] as string);
}

export async function executarValidacao(args: string[], escrever = console.log): Promise<number> {
  try {
    const dados = await lerTemas(raizDosArgumentos(args));
    if (args.includes("--hash"))
      for (const a of dados.arquivos) for (const n of a.notas) escrever(`${n.id} ${hashDaNota(n)}`);
    escrever(
      `válido: temas=${dados.temas.length} notas=${dados.arquivos.reduce((n, a) => n + a.notas.length, 0)}`,
    );
    return 0;
  } catch (erro) {
    escrever(erro instanceof ErroTemas ? erro.message : "erro ao validar Temas");
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  executarValidacao(process.argv.slice(2)).then((codigo) => {
    process.exitCode = codigo;
  });
