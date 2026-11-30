import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";
import { executarCargaMapa, type ResultadoDaCargaMapa } from "../../scripts/mapa/carregar";
import { criarPassosDeLigacoes } from "../../scripts/mapa/carregar-ligacoes";
import { criarPassosDeReferencia } from "../../scripts/mapa/carregar-referencia";
import { type Canarios, valoresDeData } from "../../scripts/mapa/conferir-sem-datas";
import {
  derivarTipos,
  type ResultadoTipos,
  type TabelasTheographic,
} from "../../scripts/mapa/derivar-theographic";
import { PASSO_CONJUNTOS, type PassoDeCarga } from "../../scripts/mapa/passos";
import { type CargaDeFixture, montarCarga } from "./mapa-carga";
import { assegurarAlvoDaSemente } from "./mapa-semente";

// A fixture bruta do Theographic (plano 03-09, com valores-canário nos 14 campos de data, em `modified` e em `createdTime`)
// levada ao banco pelos MESMOS passos da carga de produção (plano 03-50, MAPA-11): derivador, arquivos num diretório temporário,
// lock, carga. O derivador é injetável SÓ para o controle positivo (um derivador ingênuo que copia a data); o derivador real
// nunca muda. Nada aqui lê rede.

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const PASTA_DA_FIXTURE = path.join(RAIZ, "tests", "fixtures", "mapa", "theographic-amostra");

const lerJson = (nome: string) =>
  JSON.parse(readFileSync(path.join(PASTA_DA_FIXTURE, nome), "utf8"));

/** As cinco tabelas brutas da fixture do plano 03-09. */
export function lerFixtureBruta(): TabelasTheographic {
  return {
    people: lerJson("people.json"),
    places: lerJson("places.json"),
    events: lerJson("events.json"),
    verses: lerJson("verses.json"),
    books: lerJson("books.json"),
  };
}

/** Os valores-canário (campos de data, `modified` e `createdTime`, com 4 ou mais caracteres) da fixture. */
export function valoresCanario(tabelas: TabelasTheographic = lerFixtureBruta()): Canarios {
  return valoresDeData(tabelas);
}

export type Derivador = (tabelas: TabelasTheographic) => Pick<ResultadoTipos, "arquivos">;

/** Os passos reais que levam Pessoas, Lugares, eventos e as Ligações do Theographic ao banco, na ordem da carga. */
const NOMES_DOS_PASSOS = [
  "conjuntos",
  "pessoas",
  "lugares",
  "eventos",
  "ligacoes-pessoa",
  "ligacoes-lugar",
  "ligacoes-paralelas-evento",
];

function passosDoTheographic(): PassoDeCarga[] {
  const todos = [PASSO_CONJUNTOS, ...criarPassosDeReferencia(), ...criarPassosDeLigacoes()];
  const escolhidos = NOMES_DOS_PASSOS.map((nome) => todos.find((p) => p.nome === nome));
  const faltam = NOMES_DOS_PASSOS.filter((_, i) => escolhidos[i] === undefined);
  if (faltam.length > 0)
    throw new Error(`passo(s) da carga não encontrado(s): ${faltam.join(", ")}`);
  return escolhidos as PassoDeCarga[];
}

export type FixtureCarregada = {
  resultado: ResultadoDaCargaMapa;
  ids: { pessoas: string[]; lugares: string[]; eventos: string[] };
  /** Os versículos ligados (Pessoa, Lugar ou evento) e os intervalos das Paralelas dos eventos. */
  versiculos: number[];
  intervalos: { inicio: number; fim: number }[];
  /** Apaga o diretório temporário (o banco é de quem chamou). */
  limpar: () => void;
};

const lerArquivos = (r: Pick<ResultadoTipos, "arquivos">, caminho: string): string => {
  const a = r.arquivos.find((x) => x.caminho === caminho);
  if (!a) throw new Error(`derivado ausente: ${caminho}`);
  return a.conteudo;
};

/**
 * Deriva a fixture, grava os derivados num diretório temporário, trava o lock e executa os passos reais da carga no banco
 * que `cliente` abre (papel de carga). Os versículos dos eventos já têm de existir em `acervo.versiculo`.
 */
export async function carregarTheographicDeFixture(opcoes: {
  cliente: () => Promise<pg.Client>;
  tabelas?: TabelasTheographic;
  derivador?: Derivador;
}): Promise<FixtureCarregada> {
  const tabelas = opcoes.tabelas ?? lerFixtureBruta();
  const derivados = (opcoes.derivador ?? derivarTipos)(tabelas);
  const carga: CargaDeFixture = montarCarga({
    derivados: derivados.arquivos.map((a) => ({
      caminho: a.caminho,
      conteudo: a.conteudo,
      origemId: "theographic",
    })),
    registros: [{ id: "theographic" }, { id: "origem-ia" }],
  });
  try {
    const resultado = await executarCargaMapa(
      {
        pastaDerivados: carga.pastaDerivados,
        pastaIa: carga.pastaIa,
        lockDerivados: carga.lockDerivados,
        lockIa: carga.lockIa,
        datasetsYaml: carga.datasetsYaml,
        // Só banco descartável local: a fábrica recusa qualquer outro destino antes de a carga escrever.
        cliente: async () => {
          const c = await opcoes.cliente();
          try {
            assegurarAlvoDaSemente(c);
          } catch (erro) {
            await c.end().catch(() => {});
            throw erro;
          }
          return c;
        },
      },
      { escrever: () => {}, passos: passosDoTheographic() },
    );
    const pessoas = JSON.parse(lerArquivos(derivados, "theographic/pessoas.json")) as {
      id: string;
    }[];
    const lugares = JSON.parse(lerArquivos(derivados, "theographic/lugares.json")) as {
      id: string;
    }[];
    const eventos = JSON.parse(lerArquivos(derivados, "theographic/eventos.json")) as {
      id: string;
      versiculos: number[];
    }[];
    const paralelas = JSON.parse(lerArquivos(derivados, "theographic/paralelas-eventos.json")) as {
      intervalos: { inicio: number; fim: number }[];
    }[];
    const versiculos = new Set<number>(eventos.flatMap((e) => e.versiculos));
    for (const arquivo of ["theographic/versiculo-pessoa.tsv", "theographic/versiculo-lugar.tsv"])
      for (const linha of lerArquivos(derivados, arquivo).split("\n").slice(1))
        if (/^\d{8}\t/.test(linha)) versiculos.add(Number(linha.split("\t")[0]));
    return {
      resultado,
      ids: {
        pessoas: pessoas.map((p) => p.id),
        lugares: lugares.map((l) => l.id),
        eventos: eventos.map((e) => e.id),
      },
      versiculos: [...versiculos].sort((a, b) => a - b),
      intervalos: paralelas.flatMap((p) =>
        p.intervalos.map((i) => ({ inicio: i.inicio, fim: i.fim })),
      ),
      limpar: carga.limpar,
    };
  } catch (erro) {
    carga.limpar();
    throw erro;
  }
}

/** Esvazia o que a carga do Theographic gravou (só para o banco descartável de um teste que carrega duas vezes). */
export async function esvaziarMapaDaFixture(dono: pg.Client): Promise<void> {
  // O `truncate` apaga TODAS as linhas destas tabelas: só no banco descartável local de teste.
  assegurarAlvoDaSemente(dono);
  await dono.query(
    "truncate acervo.mapa_ligacao, acervo.mapa_evento_versiculo, acervo.mapa_evento, acervo.mapa_lugar, acervo.mapa_pessoa cascade",
  );
  await dono.query("delete from acervo.mapa_carga_registro");
  await dono.query("delete from acervo.conjunto_dados where id in ('theographic', 'origem-ia')");
}
