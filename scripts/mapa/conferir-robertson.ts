// Conferidor da tabela de seções da HARMONIA DE ROBERTSON (plano 03-13, MAPA-04, FUND-03, D-13/D-13b).
// "A Harmony of the Gospels for Students of the Life of Christ" (A. T. Robertson, 1922, domínio
// público) traz o "Analytical Outline of the Harmony": 185 seções (184 números, com a 128 dividida
// em 128a/128b) em 14 partes. A transcrição é NOSSA, portanto "inferida por IA, não revisada por
// pessoa" (D-13b, rótulo no cabeçalho do YAML) e este script é a CONFERÊNCIA POR MÁQUINA:
//
//   1. toda referência é chave canônica dos quatro evangelhos (conferida contra as 3.779 chaves de
//      web-falas.tsv, o inventário de versículos dos evangelhos) e está na lista do evangelho certo;
//   2. nenhuma seção se sobrepõe a outra no mesmo evangelho (nem a si mesma);
//   3. a numeração é contígua (lacuna só com declaração em `omitidas`);
//   4. título não vazio e referência em pelo menos um evangelho;
//   5. a cobertura por evangelho é medida e impressa com os buracos.
//
// Também é o SCRIPT DE EXTRAÇÃO DETERMINÍSTICA (`--extrair`): regex sobre o OCR fixado (data/raw,
// git-ignorado) que produz o rascunho das linhas LIMPA — o que o regex não pegar fica na lista de
// suspeitas para transcrição assistida por agente (nunca adivinhada aqui). Só `node:fs`, `yaml` e
// `zod`; sem rede (a origem é conferida por `mapa:baixar`, plano 03-07). O erro nomeia o campo e a
// regra, nunca carrega o arquivo inteiro.
//
// Uso:
//   pnpm exec tsx scripts/mapa/conferir-robertson.ts              # conferência (exit 0/1)
//   pnpm exec tsx scripts/mapa/conferir-robertson.ts --extrair    # rascunho determinístico (stdout)

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse as lerYaml } from "yaml";
import { z } from "zod";
import { ErroContrato } from "../../src/modules/acervo/schemas";
import { LIVROS, type Livro } from "../../src/modules/referencias/livros";
import { dataNoTexto, semRemissoesDeSecao } from "./nomes-esquema";

// ================================ modelo ================================

export type Evangelho = "mc" | "mt" | "lc" | "jo";
export type Intervalo = { inicio: number; fim: number };
export type Refs = Partial<Record<Evangelho, Intervalo[]>>;

export type Secao = {
  /** Identidade da seção na transcrição: rob-001 a rob-185 (posição no Outline). */
  id: string;
  /** Posição da seção no Outline (1 a 185; bate com o número do id). */
  ordem: number;
  /** Título em inglês, do texto do Outline (OCR limpo, sem o número da página). */
  titulo_en: string;
  /** Tradução proposta por IA (D-13b: proposta, não revisada por pessoa). */
  titulo_pt: string;
  /** Referências por evangelho, em chave canônica BBCCCVVV. */
  refs: Refs;
};

export type Omitida = {
  id: string;
  /** Por que a seção não entrou (linha ilegível, só livros fora dos evangelhos, sobreposição…). */
  motivo: string;
};

export type Documento = { origem: string; secoes: Secao[]; omitidas: Omitida[] };

export type Contagens = {
  secoes: number;
  omitidas: number;
  porEvangelho: Record<Evangelho, { total: number; cobertos: number; semSecao: number }>;
};

export type Conferencia = { problemas: string[]; contagens: Contagens };

/** Rascunho da extração determinística (sem título em português, sem curadoria). */
export type SecaoBruta = {
  numero: number;
  letra: string;
  titulo_en: string;
  pagina: number | null;
  refs: Refs;
  linha: number;
};

/** Linha que o regex não pegou (ou reprova na gramática): para transcrição assistida por agente. */
export type Suspeita = { numero: number | null; linha: number; texto: string; motivo: string };

// ================================ evangelhos ================================

const EVANGELHOS: readonly { sigla: Evangelho; nomes: string[]; livro: Livro; nome: string }[] = [
  { sigla: "mc", nomes: ["Mark"], livro: LIVROS[40] as Livro, nome: "Marcos" },
  { sigla: "mt", nomes: ["Matt."], livro: LIVROS[39] as Livro, nome: "Mateus" },
  { sigla: "lc", nomes: ["Luke"], livro: LIVROS[41] as Livro, nome: "Lucas" },
  { sigla: "jo", nomes: ["John"], livro: LIVROS[42] as Livro, nome: "João" },
];

const POR_SIGLA = new Map(EVANGELHOS.map((e) => [e.sigla, e]));

const nomeDoLivro = (sigla: Evangelho) => POR_SIGLA.get(sigla)?.nome ?? sigla;
const livroDaSigla = (sigla: Evangelho) => {
  const l = POR_SIGLA.get(sigla)?.livro;
  if (!l) throw new ErroContrato(`evangelho desconhecido: ${sigla}`);
  return l;
};

/** Livros citados pelo Outline que não são evangelhos (medidos: só "1 Cor." e "Acts" ocorrem). */
const RE_LIVRO_FORA = /^(?:1\s*Cor\.?|2\s*Cor\.?|Acts)\b/;

// ================================ ruído de OCR ================================
// Cada regra é determinística e cita onde ocorre no bruto fixado (sha256 no registro da origem).
const RUIDO: readonly [RegExp, string, string][] = [
  [/\bMarkl\b/g, "Mark 1", "§20: “Markl: 1” é “Mark 1: 1” com o “1:” fundido em “l:”"],
  [/(\d)\s*\^\s*(-)/g, "$1$2", "§55: “5^-13” é “5-13” (acento circunflexo do OCR antes do traço)"],
  [/:\s*\./g, ":", "§129: “Luke 19:.” é “Luke 19:” (ponto solto depois do capítulo)"],
  [
    /(\d)\s*:\s+(?=Mark\b|Matt\.?\s|Luke\b|John\b)/g,
    "$1; ",
    "§169: “16: 1: Matt.” é “16: 1; Matt.”",
  ],
];

function semRuido(linha: string): string {
  let t = linha.replace(/\s+/g, " ").trim();
  t = t.replace(/[.\s]+$/, "");
  for (const [re, para] of RUIDO) t = t.replace(re, para);
  return t.replace(/\s+/g, " ").trim();
}

// ================================ gramática das referências ================================

const RE_LIVRO_EV = /^(Mark|Matt\.?|Luke|John)\s*(.*)$/;
const RE_CV_CV = /^(\d+)\s*:\s*(\d+)\s*-\s*(\d+)\s*:\s*(\d+)$/;
const RE_CV_V = /^(\d+)\s*:\s*(\d+)\s*-\s*(\d+)$/;
const RE_CV = /^(\d+)\s*:\s*(\d+)$/;
const RE_CC = /^(\d+)\s*-\s*(\d+)$/;
const RE_N = /^(\d+)$/;

/** A forma de uma peça de referência depois do nome do livro (ou continuando o corrente). */
type FormaPeca =
  | { tipo: "cap:ver-cap:ver"; c1: number; v1: number; c2: number; v2: number }
  | { tipo: "cap:ver-ver"; c: number; v1: number; v2: number }
  | { tipo: "cap:ver"; c: number; v: number }
  | { tipo: "faixa"; a: number; b: number } // capítulos (com livro) ou versículos (sem livro)
  | { tipo: "numero"; n: number }; // capítulo (com livro) ou versículo (sem livro)

function formaDaPeca(peca: string): FormaPeca | null {
  let m = RE_CV_CV.exec(peca);
  if (m)
    return {
      tipo: "cap:ver-cap:ver",
      c1: Number(m[1]),
      v1: Number(m[2]),
      c2: Number(m[3]),
      v2: Number(m[4]),
    };
  m = RE_CV_V.exec(peca);
  if (m) return { tipo: "cap:ver-ver", c: Number(m[1]), v1: Number(m[2]), v2: Number(m[3]) };
  m = RE_CV.exec(peca);
  if (m) return { tipo: "cap:ver", c: Number(m[1]), v: Number(m[2]) };
  m = RE_CC.exec(peca);
  if (m) return { tipo: "faixa", a: Number(m[1]), b: Number(m[2]) };
  m = RE_N.exec(peca);
  if (m) return { tipo: "numero", n: Number(m[1]) };
  return null;
}

/**
 * Interpreta UMA linha (ou bloco emendado) de referências do Outline e devolve os intervalos por
 * evangelho em chave BBCCCVVV. Capítulo sem versículo (“Luke 12.”) expande até o último versículo
 * do capítulo (livros.ts); o resto é o que está escrito. Não valida contra o inventário — a
 * CONFERÊNCIA (conferirSecoes) é quem reprova chave inexistente; aqui reprova só o que a gramática
 * não lê, com o motivo nomeado.
 */
export function interpretarRefs(linha: string): Refs {
  const texto = semRuido(linha);
  const refs: Refs = {};
  let corrente: { sigla: Evangelho; capitulo: number } | null = null;

  const por = (sigla: Evangelho, inicio: number, fim: number): void => {
    const lista = refs[sigla] ?? [];
    lista.push({ inicio, fim });
    refs[sigla] = lista;
  };

  const capituloInteiro = (sigla: Evangelho, cap: number, onde: string): void => {
    const livro = livroDaSigla(sigla);
    if (cap < 1 || cap > livro.capitulos)
      throw new ErroContrato(`${onde}: capítulo ${cap} não existe em ${livro.nome}`);
    por(
      sigla,
      livro.numero * 1_000_000 + cap * 1_000 + 1,
      livro.numero * 1_000_000 + cap * 1_000 + (livro.ultimoVersiculo[cap - 1] as number),
    );
  };

  for (const parteBruta of texto.split(";")) {
    const parte = parteBruta.trim();
    if (!parte) continue;
    if (RE_LIVRO_FORA.test(parte)) {
      // livro fora dos quatro evangelhos: a parte inteira é dele, é descartada e não deixa livro
      // corrente (a próxima referência sem livro reprova, nunca herda o evangelho anterior)
      corrente = null;
      continue;
    }
    const mEv = RE_LIVRO_EV.exec(parte);
    let siglaDaParte: Evangelho | null = null;
    let corpo = parte;
    if (mEv) {
      const nome = mEv[1] ?? "";
      siglaDaParte = (
        nome.startsWith("Matt") ? "mt" : nome === "Mark" ? "mc" : nome === "Luke" ? "lc" : "jo"
      ) as Evangelho;
      corpo = (mEv[2] ?? "").trim();
      corrente = null;
    }
    const pecas = corpo
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0);

    pecas.forEach((peca, i) => {
      // Só a PRIMEIRA peça depois do nome do livro pode ser capítulo ou faixa de capítulos
      // (“Luke 12.”, “Matt. 5-7”); as demais peças da vírgula são versículos do capítulo corrente
      const comLivro = i === 0 && siglaDaParte !== null;
      const alvo = siglaDaParte ?? corrente?.sigla;
      if (alvo === null || alvo === undefined)
        throw new ErroContrato(
          `referência sem livro: “${parte}” (depois de livro fora dos evangelhos ou no começo)`,
        );
      const livro = livroDaSigla(alvo);
      const base = livro.numero * 1_000_000;
      const onde = parte;
      const forma = formaDaPeca(peca);
      if (forma === null)
        throw new ErroContrato(`${onde}: referência ilegível “${peca}” (linha de OCR não lida)`);
      switch (forma.tipo) {
        case "cap:ver-cap:ver":
          por(alvo, base + forma.c1 * 1_000 + forma.v1, base + forma.c2 * 1_000 + forma.v2);
          corrente = { sigla: alvo, capitulo: forma.c2 };
          break;
        case "cap:ver-ver":
          por(alvo, base + forma.c * 1_000 + forma.v1, base + forma.c * 1_000 + forma.v2);
          corrente = { sigla: alvo, capitulo: forma.c };
          break;
        case "cap:ver":
          por(alvo, base + forma.c * 1_000 + forma.v, base + forma.c * 1_000 + forma.v);
          corrente = { sigla: alvo, capitulo: forma.c };
          break;
        case "faixa":
          if (comLivro) {
            // faixa de capítulos inteiros (ex.: “Matt. 5-7” do §54)
            if (forma.a < 1 || forma.b > livro.capitulos || forma.a > forma.b)
              throw new ErroContrato(
                `${onde}: capítulos ${forma.a}-${forma.b} não existem em ${livro.nome}`,
              );
            const ultimo = livro.ultimoVersiculo[forma.b - 1] as number;
            por(alvo, base + forma.a * 1_000 + 1, base + forma.b * 1_000 + ultimo);
            corrente = { sigla: alvo, capitulo: forma.b };
          } else {
            const cap = corrente?.capitulo;
            if (corrente === null || cap === undefined)
              throw new ErroContrato(`${onde}: intervalo “${peca}” sem capítulo corrente`);
            por(alvo, base + cap * 1_000 + forma.a, base + cap * 1_000 + forma.b);
          }
          break;
        case "numero":
          if (comLivro) {
            capituloInteiro(alvo, forma.n, onde); // “Luke 12.” do §108
            corrente = { sigla: alvo, capitulo: forma.n };
          } else {
            const cap = corrente?.capitulo;
            if (corrente === null || cap === undefined)
              throw new ErroContrato(`${onde}: versículo “${peca}” sem capítulo corrente`);
            por(alvo, base + cap * 1_000 + forma.n, base + cap * 1_000 + forma.n);
          }
          break;
      }
    });
  }
  return refs;
}

// ================================ conferência ================================

const RE_ID = /^rob-(\d{3})$/;
const PREFIXO: Record<Evangelho, { min: number; max: number }> = {
  mc: { min: 41_000_000, max: 41_999_999 },
  mt: { min: 40_000_000, max: 40_999_999 },
  lc: { min: 42_000_000, max: 42_999_999 },
  jo: { min: 43_000_000, max: 43_999_999 },
};

/**
 * A conferência por máquina: reprova chave fora do inventário, chave na lista do evangelho errado,
 * intervalo invertido, sobreposição (na mesma seção ou entre duas seções do mesmo evangelho),
 * numeração não contígua sem declaração, título vazio e seção sem referência. Devolve SÓ contagens
 * (seções, cobertura por evangelho com os buracos) e a lista de problemas.
 */
export function conferirSecoes(
  secoes: readonly Secao[],
  omitidas: readonly Omitida[],
  inventario: ReadonlySet<number>,
): Conferencia {
  const problemas: string[] = [];
  const vistos = new Set<string>();

  const declarar = (id: string, motivo: string, extra?: string): void => {
    problemas.push(extra === undefined ? `${id}: ${motivo}` : `${id}: ${motivo} (${extra})`);
  };

  // --- por seção ---
  const porEvangelho: Record<Evangelho, { total: number; cobertos: number; semSecao: number }> = {
    mc: { total: 0, cobertos: 0, semSecao: 0 },
    mt: { total: 0, cobertos: 0, semSecao: 0 },
    lc: { total: 0, cobertos: 0, semSecao: 0 },
    jo: { total: 0, cobertos: 0, semSecao: 0 },
  };
  for (const e of EVANGELHOS)
    for (const k of inventario)
      if (k >= e.livro.numero * 1_000_000 && k < (e.livro.numero + 1) * 1_000_000)
        porEvangelho[e.sigla].total++;

  // (id, sigla, inicio, fim) por evangelho, para a conferência de sobreposição entre seções
  const intervalos: { id: string; sigla: Evangelho; inicio: number; fim: number }[] = [];

  for (const s of secoes) {
    const mId = RE_ID.exec(s.id);
    if (!mId) {
      declarar(s.id || "(sem id)", "id fora do padrão rob-NNN");
      continue;
    }
    if (vistos.has(s.id)) declarar(s.id, "id repetido");
    vistos.add(s.id);
    const numero = Number(mId[1]);
    if (s.ordem !== numero) declarar(s.id, `ordem ${s.ordem} difere do número do id (${numero})`);
    if (!s.titulo_en.trim()) declarar(s.id, "título vazio (titulo_en)");
    if (!s.titulo_pt.trim()) declarar(s.id, "título vazio (titulo_pt)");
    const siglas = Object.keys(s.refs) as Evangelho[];
    if (siglas.length === 0 || siglas.every((g) => (s.refs[g] ?? []).length === 0)) {
      declarar(s.id, "sem referência em nenhum evangelho");
      continue;
    }
    for (const sigla of siglas) {
      const lista = s.refs[sigla] ?? [];
      if (!POR_SIGLA.has(sigla)) {
        declarar(s.id, `evangelho desconhecido: ${sigla}`);
        continue;
      }
      for (const r of lista) {
        const { min, max } = PREFIXO[sigla];
        if (r.inicio < min || r.inicio > max || r.fim < min || r.fim > max)
          declarar(
            s.id,
            `chave não é de ${nomeDoLivro(sigla)}`,
            `lista ${sigla}: ${r.inicio}-${r.fim}`,
          );
        if (r.inicio > r.fim)
          declarar(s.id, "intervalo invertido (inicio > fim)", `${sigla}: ${r.inicio} > ${r.fim}`);
        for (const k of [r.inicio, r.fim])
          if (!inventario.has(k))
            declarar(s.id, `chave ${k} não está no inventário (web-falas.tsv)`, `lista ${sigla}`);
        intervalos.push({ id: s.id, sigla, inicio: r.inicio, fim: r.fim });
      }
      // sobreposição DENTRO da mesma seção (a mesma referência listada duas vezes)
      const ordenada = [...lista].sort((a, b) => a.inicio - b.inicio);
      for (let i = 1; i < ordenada.length; i++) {
        const a = ordenada[i - 1] as Intervalo;
        const b = ordenada[i] as Intervalo;
        if (b.inicio <= a.fim)
          declarar(
            s.id,
            "intervalos sobrepõem-se na mesma seção",
            `${sigla}: ${a.inicio}-${a.fim} × ${b.inicio}-${b.fim}`,
          );
      }
    }
  }

  // --- sobreposição entre duas seções no mesmo evangelho ---
  for (const sigla of ["mc", "mt", "lc", "jo"] as const) {
    const doEvangelho = intervalos
      .filter((i) => i.sigla === sigla)
      .sort((a, b) => a.inicio - b.inicio);
    for (let i = 1; i < doEvangelho.length; i++) {
      const a = doEvangelho[i - 1] as { id: string; sigla: Evangelho; inicio: number; fim: number };
      const b = doEvangelho[i] as typeof a;
      if (b.inicio <= a.fim)
        problemas.push(
          `sobreposição: ${a.id} × ${b.id} em ${sigla} ${a.inicio}-${a.fim} × ${b.inicio}-${b.fim}`,
        );
    }
  }

  // --- numeração contígua (a lacuna só entra declarada em omitidas) ---
  for (const o of omitidas) {
    const mId = RE_ID.exec(o.id);
    if (!mId) {
      declarar(o.id || "(sem id)", "omitida com id fora do padrão rob-NNN");
      continue;
    }
    if (vistos.has(o.id)) declarar(o.id, "id repetido (está em secoes e em omitidas)");
    vistos.add(o.id);
    if (!o.motivo.trim()) declarar(o.id, "omitida sem motivo");
  }
  const numeros = [...vistos].map((id) => Number(RE_ID.exec(id)?.[1] ?? 0)).filter((n) => n > 0);
  const maximo = numeros.length > 0 ? Math.max(...numeros) : 0;
  const declarados = new Set(vistos);
  for (let n = 1; n <= maximo; n++) {
    const id = `rob-${String(n).padStart(3, "0")}`;
    if (!declarados.has(id))
      problemas.push(`numeração: ${id} ausente (declare a lacuna em omitidas)`);
  }

  // --- cobertura por evangelho (os buracos) ---
  for (const e of EVANGELHOS) {
    const cobertos = new Set<number>();
    for (const i of intervalos)
      if (i.sigla === e.sigla)
        for (const k of inventario) if (k >= i.inicio && k <= i.fim) cobertos.add(k);
    porEvangelho[e.sigla].cobertos = cobertos.size;
    porEvangelho[e.sigla].semSecao = porEvangelho[e.sigla].total - cobertos.size;
  }

  return {
    problemas,
    contagens: { secoes: secoes.length, omitidas: omitidas.length, porEvangelho },
  };
}

// ================================ contrato do YAML ================================

export const ROTULO_ORIGEM =
  "Harmonia de Robertson, 1922, transcrita por IA, não revisada por pessoa";

const intervaloYaml = z.strictObject({
  inicio: z.number().int().positive(),
  fim: z.number().int().positive(),
});

const refsYaml = z
  .strictObject({
    mc: z.array(intervaloYaml).min(1).optional(),
    mt: z.array(intervaloYaml).min(1).optional(),
    lc: z.array(intervaloYaml).min(1).optional(),
    jo: z.array(intervaloYaml).min(1).optional(),
  })
  .refine((o) => Object.values(o).some((l) => (l ?? []).length > 0), {
    message: "pelo menos um evangelho com referência",
  });

const secaoYaml = z.strictObject({
  id: z.string().regex(RE_ID, "id deve ser rob-NNN (posição no Outline, 001 a 185)"),
  ordem: z.number().int().min(1),
  titulo_en: z.string().min(1),
  // MAPA-11: o título em português chega à tela; data, era e ano por extenso não passam (a remissão "§ 107" não é ano).
  titulo_pt: z
    .string()
    .min(1)
    .refine(
      (t) => dataNoTexto(semRemissoesDeSecao(t)) === null,
      "titulo_pt não pode conter data, era ou ano por extenso (MAPA-11)",
    ),
  refs: refsYaml,
});

const documentoYaml = z.strictObject({
  origem: z.literal(ROTULO_ORIGEM),
  secoes: z.array(secaoYaml).min(1),
  omitidas: z.array(
    z.strictObject({
      id: z.string().regex(RE_ID),
      motivo: z.string().min(1),
    }),
  ),
});

/** Interpreta o YAML das seções; reprova com ErroContrato nomeando o campo e a regra. */
export function interpretarYaml(texto: string, arquivo = "robertson-secoes.yaml"): Documento {
  let dado: unknown;
  try {
    dado = lerYaml(texto);
  } catch {
    throw new ErroContrato(`${arquivo}: YAML ilegível`);
  }
  if (dado == null) throw new ErroContrato(`${arquivo}: arquivo vazio`);
  const r = documentoYaml.safeParse(dado);
  if (!r.success) {
    const mensagens = r.error.issues
      .slice(0, 8)
      .map((i) => `${i.path.join(".") || "(raiz)"}: ${i.message}`);
    throw new ErroContrato(`${arquivo}: ${mensagens.join("; ")}`);
  }
  return r.data;
}

// ================================ inventário ================================

/** Lê o TSV web-falas.tsv (3.779 chaves) — o inventário de versículos dos quatro evangelhos. */
export function lerInventarioTsv(caminho: string): Set<number> {
  const chaves = new Set<number>();
  for (const linha of readFileSync(caminho, "utf8").split("\n")) {
    const t = linha.trim();
    if (!t) continue;
    const id = Number(t.split("\t")[0]);
    if (!Number.isInteger(id) || id <= 0)
      throw new ErroContrato(`inventário ilegível: ${path.basename(caminho)} (linha “${t}”)`);
    chaves.add(id);
  }
  return chaves;
}

// ================================ extração determinística ================================

/** A sequência de seções do Outline: 1..127, 128a, 128b, 129..184 (= 185 seções, prefácio do livro). */
function sequenciaDoOutline(): { numero: number; letra: string }[] {
  const seq: { numero: number; letra: string }[] = [];
  for (let n = 1; n <= 127; n++) seq.push({ numero: n, letra: "" });
  seq.push({ numero: 128, letra: "a" }, { numero: 128, letra: "b" });
  for (let n = 129; n <= 184; n++) seq.push({ numero: n, letra: "" });
  return seq;
}

const RE_CABECALHO = /^[^0-9]{0,20}?(\d{1,3})\s*([ab]?)\s*[^0-9A-Za-z]{0,3}:\s*(.*)$/;
const RE_COMECA_LIVRO = /^(?:Mark|Matt\.?|Luke|John|1\s*Cor\.?|2\s*Cor\.?|Acts)\s*[:\d]/;
// continuação de referência: começa com número e traz “:” ou “-” (marcador de página “15” não é)
const RE_CONTINUACAO = /^\d[\d\s]*[-:]/;
// linha só de número/ponto: marcador de página entre o cabeçalho e o título
const RE_MARCADOR = /^[\d\s.]+$/;

/**
 * Extração determinística do Analytical Outline (regex, sem máquina de inferência): percorre a
 * região do Outline, casa o cabeçalho de cada seção na ordem esperada (com o ruído de cabeçalho
 * conhecido: “Ill:” é 111, “Jb 11^:” é 117), junta o título (hífen de fim de linha re-emendado,
 * número de página removido) e interpreta as referências com a gramática. O que a gramática não
 * lê entra em `suspeitas` com o motivo — para transcrição assistida por agente, NUNCA inventada.
 */
export function extrairSecoes(textoOutline: string): {
  secoes: SecaoBruta[];
  suspeitas: Suspeita[];
} {
  const linhas = textoOutline.split("\n");
  const sequencia = sequenciaDoOutline();
  let idx = 0;
  const secoes: SecaoBruta[] = [];
  const suspeitas: Suspeita[] = [];

  // estado da seção corrente: coletando o título, coletando as referências, ou depois delas
  // (as seções 54 e 64 têm subitens com referências próprias que NÃO são seções)
  let atual: {
    numero: number;
    letra: string;
    linha: number;
    titulo: string[];
    refs: string[];
  } | null = null;
  let fase: "titulo" | "refs" | "pos" | "nada" = "nada";

  const fechar = (): void => {
    if (!atual) return;
    const secao = atual;
    atual = null;
    const tituloBruto = secao.titulo.join(" ").replace(/\s+/g, " ").trim();
    const mPag = /\s+(\d+)\s*$/.exec(tituloBruto);
    const pagina = mPag ? Number(mPag[1]) : null;
    const titulo_en = tituloBruto
      .replace(/\s+\d+\s*$/, "")
      .replace(/(\p{L})-\s+(\p{L})/gu, "$1$2") // hífen de fim de linha re-emendado (RE- SEARCH)
      .replace(/[\s.]+$/, "")
      .trim();
    if (titulo_en.length === 0)
      suspeitas.push({
        numero: secao.numero,
        linha: secao.linha,
        texto: tituloBruto,
        motivo: "título ilegível",
      });
    if (secao.refs.length === 0)
      suspeitas.push({
        numero: secao.numero,
        linha: secao.linha,
        texto: tituloBruto,
        motivo: "sem linha de referências encontrada (transcrever à mão)",
      });
    try {
      const refs = interpretarRefs(secao.refs.join(" "));
      secoes.push({
        numero: secao.numero,
        letra: secao.letra,
        titulo_en,
        pagina,
        refs,
        linha: secao.linha,
      });
    } catch (erro) {
      suspeitas.push({
        numero: secao.numero,
        linha: secao.linha,
        texto: secao.refs.join(" ") || "(sem linha de referências)",
        motivo: (erro as Error).message,
      });
    }
  };

  for (let i = 0; i < linhas.length; i++) {
    let s = (linhas[i] ?? "").trim();
    if (!s) continue;
    // ruído de cabeçalho conhecido (OCR): “Ill:” é 111 e “Jb 11^:” é 117
    if (s.startsWith("Ill:")) s = `111:${s.slice(4)}`;
    if (/^Jb\s*11\^?\s*:/.test(s)) s = s.replace(/^Jb\s*11\^?\s*:/, "117:");

    const m = RE_CABECALHO.exec(s);
    if (m) {
      const par = { numero: Number(m[1]), letra: m[2] ?? "" };
      const esperado = sequencia[idx];
      if (esperado && par.numero === esperado.numero && par.letra === esperado.letra) {
        fechar();
        atual = {
          numero: par.numero,
          letra: par.letra,
          linha: i + 1,
          titulo: [(m[3] ?? "").trim()],
          refs: [],
        };
        fase = "titulo";
        idx++;
        continue;
      }
      // casa como cabeçalho mas NÃO é o esperado: linha de referência (ex.: “Luke 1: 1-4.” casa
      // por causa do “1:”) ou subitem; o cabeçalho de verdade sempre casa o número esperado
      if (fase === "refs" && atual) {
        atual.refs.push(s); // ex.: “Luke 19:.” do §129
        continue;
      }
      if (fase === "pos") continue; // subitem das seções 54/64 (ex.: “1: To the Crowds by the Sea”)
      if (fase === "nada") continue; // cabeçalho de página, PART… antes da primeira seção
      // fase “titulo”: começa com livro → É a linha de referências da seção
      if (atual && RE_COMECA_LIVRO.test(semRuido(s))) {
        fase = "refs";
        atual.refs.push(s);
        continue;
      }
      if (RE_MARCADOR.test(s)) continue; // número/pontos solto: marcador de página
      suspeitas.push({
        numero: esperado?.numero ?? null,
        linha: i + 1,
        texto: s,
        motivo: "cabeçalho fora da sequência (seção esperada não encontrada)",
      });
      continue;
    }
    if (fase === "nada" || !atual) continue; // PART, SECTION PAGE, marcador de página, título de parte…
    if (fase === "titulo") {
      if (RE_COMECA_LIVRO.test(semRuido(s))) {
        fase = "refs";
        atual.refs.push(s);
        continue;
      }
      if (RE_MARCADOR.test(s)) continue; // número solto entre o cabeçalho e o título (marcador)
      atual.titulo.push(s); // continuação do título
      continue;
    }
    if (fase === "refs") {
      // só linhas de referência continuam; o resto fecha a coleta (subtítulos das seções 54/64)
      if (RE_COMECA_LIVRO.test(semRuido(s)) || RE_CONTINUACAO.test(s)) atual.refs.push(s);
      else fase = "pos";
    }
    // fase “pos”: subitens e ruído entre seções — ignorados
  }
  fechar();
  return { secoes, suspeitas };
}

/** A região do Analytical Outline no bruto: do primeiro cabeçalho todo-maiúsculo até a tabela final. */
export function recortarOutline(textoBruto: string): { texto: string; linhaInicial: number } {
  const linhas = textoBruto.split("\n");
  const inicio = linhas.findIndex((l) =>
    /^ANALYTICAL\s+OUTLINE\s+OF\s+THE\s+HARMONY\s*$/.test(l.trim()),
  );
  if (inicio < 0)
    throw new ErroContrato("bruto sem o Analytical Outline (cabeçalho não encontrado)");
  const fim = linhas.findIndex((l, i) => i > inicio && /TABLE\s+FOR\s+FINDING/.test(l));
  if (fim < 0)
    throw new ErroContrato("bruto sem o fim do Outline (TABLE FOR FINDING não encontrada)");
  return { texto: linhas.slice(inicio, fim).join("\n"), linhaInicial: inicio + 1 };
}

// ================================ principal ================================

const RAIZ = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ARQUIVO_SECOES = path.join(RAIZ, "data", "mapa-ia", "robertson-secoes.yaml");
const ARQUIVO_INVENTARIO = path.join(RAIZ, "data", "mapa-derivados", "web-falas.tsv");
const ARQUIVO_BRUTO = path.join(
  RAIZ,
  "data",
  "raw",
  "mapa",
  "harmonia-robertson",
  "harmonyofgospels00robe_djvu.txt",
);

function modoConferir(): number {
  const doc = interpretarYaml(readFileSync(ARQUIVO_SECOES, "utf8"));
  const inventario = lerInventarioTsv(ARQUIVO_INVENTARIO);
  const { problemas, contagens } = conferirSecoes(doc.secoes, doc.omitidas, inventario);
  const p = contagens.porEvangelho;
  console.log(
    `robertson-secoes: ${contagens.secoes} seções (${contagens.omitidas} omitidas) · ` +
      `mc ${p.mc?.cobertos}/${p.mc?.total} (buracos ${p.mc?.semSecao}) · ` +
      `mt ${p.mt?.cobertos}/${p.mt?.total} (buracos ${p.mt?.semSecao}) · ` +
      `lc ${p.lc?.cobertos}/${p.lc?.total} (buracos ${p.lc?.semSecao}) · ` +
      `jo ${p.jo?.cobertos}/${p.jo?.total} (buracos ${p.jo?.semSecao})`,
  );
  for (const problema of problemas) console.error(`REPROVADO ${problema}`);
  return problemas.length === 0 ? 0 : 1;
}

function modoExtrair(): number {
  const { texto, linhaInicial } = recortarOutline(readFileSync(ARQUIVO_BRUTO, "utf8"));
  const { secoes, suspeitas } = extrairSecoes(texto);
  for (const s of secoes) {
    const refs = Object.entries(s.refs)
      .map(([g, lista]) => `${g}=[${(lista ?? []).map((r) => `${r.inicio}-${r.fim}`).join(" ")}]`)
      .join(" ");
    console.log(
      `§${s.numero}${s.letra} (linha ${linhaInicial + s.linha - 1}, p. ${s.pagina ?? "?"}) ${s.titulo_en}`,
    );
    console.log(`    ${refs}`);
  }
  console.error(`--- ${secoes.length} seções extraídas, ${suspeitas.length} suspeitas ---`);
  for (const s of suspeitas)
    console.error(
      `SUSPEITA §${s.numero ?? "?"} linha ${linhaInicial + s.linha - 1}: ${s.motivo} | ${s.texto}`,
    );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const extrair = process.argv.slice(2).includes("--extrair");
  process.exit(extrair ? modoExtrair() : modoConferir());
}
