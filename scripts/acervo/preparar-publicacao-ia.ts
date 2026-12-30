// pnpm acervo:ia:preparar --fichas <pasta> --propostas <pasta> [--reservado <arquivo>]... [--verificar | --travar] [--saida <pasta>]
//
// Gera, a partir das pastas PRIVADAS passadas por parâmetro (nenhuma pasta padrão para o privado), os arquivos versionados que o
// passo do build carrega: `data/acervo-ia/fichas/<slug>.yaml` e `data/acervo-ia/graus.yaml`. Determinístico (rodar duas vezes dá
// bytes idênticos) e sanitizado: sem comentário de rascunho, a `edicao_consultada` DERIVADA de `editora` e `ano` (e sempre começando
// por "A confirmar", porque o banco recusa a verificação humana enquanto ela começar assim), só os campos do contrato.
//
//   --reservado <arquivo>   (repetível) texto que NUNCA pode ir para o produto (avaliação reservada, notas do dono): qualquer linha de
//                           60 caracteres ou mais dele que apareça na saída recusa a geração, sem escrever. A mensagem nomeia só o
//                           número do arquivo reservado e a linha, nunca o texto.
//   --verificar             não escreve; sai 1 se o que está no produto difere do que as pastas privadas gerariam
//   --travar sem pastas     valida os arquivos publicados e grava só o lock, preservando os YAMLs
//   --travar                grava o lock (`data/acervo-ia.lock.json`) subindo a `revisao` só do arquivo cujo conteúdo mudou
//
// A lista de termos internos é GENÉRICA e mora só aqui e no teste; a lista extra do portão de publicação cobre o resto no histórico.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { stringify as escreverYaml, parse as lerYaml } from "yaml";
import {
  ErroContrato,
  interpretarFichaYaml,
  interpretarPropostasYaml,
} from "../../src/modules/acervo/schemas";
import {
  ARQUIVO_DOS_GRAUS,
  arquivosEmDisco,
  CAMINHO_LOCK_IA,
  ErroPublicacaoIa,
  type LockIa,
  lerLockIa,
  PASTA_DAS_FICHAS,
  PASTA_IA,
  sha256,
  verificarPublicacaoIa,
} from "./publicacao-ia";

export class ErroDoPreparador extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = "ErroDoPreparador";
  }
}

/** Termos de organização, pessoas, ferramentas e do processo de planejamento que nunca podem sair no repositório público. */
export const TERMOS_INTERNOS: readonly { regra: string; padrao: RegExp }[] = [
  {
    regra: "termo-de-processo",
    padrao: /\b(dono|rodada|revisor|revisão cruzada|gabarito|auditoria|orquestrador)\b/i,
  },
  { regra: "decisao-numerada", padrao: /\bD-\d{2}\b/ },
  { regra: "plano-ou-fase", padrao: /\b(plano|fase)\s+\d|\b0\d-\d{2}\b/i },
  {
    regra: "ferramenta-de-ia",
    padrao:
      /\b(GLM|Kimi|Claude|Anthropic|OpenAI|Moonshot|GSD)\b|\bCodex\b(?!\s+(Sinaiticus|Vaticanus|Bezae|Alexandrinus|Ephraemi|Washingtonianus|Claromontanus))/i,
  },
  { regra: "pessoa", padrao: /\b(Gustavo|Marcio)\b/ },
  {
    regra: "sinalizacao-de-rascunho",
    padrao: /TEXTO A CORRIGIR|RASCUNHO N[ÃA]O VERIFICADO|\bTODO\b|\bFIXME\b/,
  },
];

export type Vazamento = { arquivo: string; regra: string; linha: number | null };

const colapsar = (t: string) => t.replace(/\s+/g, " ").trim();

/** Linhas de 60 caracteres ou mais de um arquivo reservado, já normalizadas (espaço colapsado). */
export function linhasReservadas(texto: string): { linha: number; trecho: string }[] {
  return texto
    .split("\n")
    .map((l, i) => ({ linha: i + 1, trecho: colapsar(l) }))
    .filter((l) => l.trecho.length >= 60);
}

/** Todos os textos (valores) de um YAML já lido, sem as chaves: é o que o Estudante leria, sem o escape da serialização. */
function textosDoYaml(valor: unknown, saida: string[] = []): string[] {
  if (typeof valor === "string") saida.push(valor);
  else if (Array.isArray(valor)) for (const v of valor) textosDoYaml(v, saida);
  else if (valor !== null && typeof valor === "object")
    for (const v of Object.values(valor)) textosDoYaml(v, saida);
  return saida;
}

/**
 * Tudo o que não pode ir para o produto, por arquivo: comentário de rascunho (`#`), termo interno, edição que não começa por
 * "A confirmar" em ficha de memória e linha de arquivo reservado. Devolve SÓ nome do arquivo, a regra e a linha: nunca o texto achado.
 */
export function acharVazamentos(
  saidas: readonly { nome: string; texto: string }[],
  reservados: readonly { numero: number; texto: string }[] = [],
): Vazamento[] {
  const achados: Vazamento[] = [];
  const reservadasPorArquivo = reservados.map((r) => ({
    numero: r.numero,
    linhas: linhasReservadas(r.texto),
  }));
  for (const s of saidas) {
    const linhas = s.texto.split("\n");
    linhas.forEach((l, i) => {
      if (/^\s*#/.test(l))
        achados.push({ arquivo: s.nome, regra: "comentario-de-rascunho", linha: i + 1 });
      for (const t of TERMOS_INTERNOS)
        if (t.padrao.test(l)) achados.push({ arquivo: s.nome, regra: t.regra, linha: i + 1 });
    });
    if (s.nome.startsWith(`${PASTA_DAS_FICHAS}/`)) {
      const edicao = /^edicao_consultada:\s*(.*)$/m.exec(s.texto)?.[1] ?? "";
      const consultaDireta = /^origem_do_rascunho:\s*["']?consulta-direta["']?\s*$/m.test(s.texto);
      if (!consultaDireta && !/^["']?A confirmar/.test(edicao.trim()))
        achados.push({ arquivo: s.nome, regra: "edicao-nao-comeca-por-a-confirmar", linha: null });
    }
    // A serialização do YAML ESCAPA o que o texto reservado traz cru (barra invertida, aspas, caractere de controle, acentos em escape),
    // então comparar só o texto serializado deixa passar a linha reservada. Compara também os VALORES decodificados, um a um e juntos.
    const corpoSerializado = colapsar(s.texto);
    let decodificado = "";
    try {
      const valores = textosDoYaml(lerYaml(s.texto)).map(colapsar);
      decodificado = [...valores, valores.join(" ")].join("\n");
    } catch {
      // Texto que não é YAML (o teste usa pedaços): vale a comparação do texto serializado.
    }
    for (const r of reservadasPorArquivo)
      for (const l of r.linhas) {
        const prefixo = l.trecho.slice(0, 60);
        if (corpoSerializado.includes(prefixo) || decodificado.includes(prefixo))
          achados.push({
            arquivo: s.nome,
            regra: `linha-reservada(arquivo ${r.numero}, linha ${l.linha})`,
            linha: null,
          });
      }
  }
  return achados;
}

export const descreverVazamento = (v: Vazamento): string =>
  `${v.arquivo}${v.linha === null ? "" : `:${v.linha}`}: ${v.regra}`;

function edicaoDerivada(editora: unknown, ano: unknown): string {
  const partes = [editora, ano].filter(
    (x) => x !== null && x !== undefined && String(x).trim() !== "",
  );
  return partes.length > 0 ? `A confirmar: ${partes.join(", ")}` : "A confirmar";
}

const CHAVES_DA_FICHA = [
  "slug",
  "titulo",
  "autor",
  "ano",
  "editora",
  "edicao_consultada",
  "estado",
  "origem_do_rascunho",
  "idioma_trechos",
  "nivel",
  "obra_protegida",
  "localizador",
  "tese_pt",
  "limites_pt",
  "serve_a",
  "itens",
] as const;

const ESCREVER = { lineWidth: 110, defaultStringType: "PLAIN", defaultKeyType: "PLAIN" } as const;

function lerYamlsDe(pasta: string): { nome: string; texto: string }[] {
  if (!existsSync(pasta)) throw new ErroDoPreparador("a pasta de fichas não existe");
  const nomes = readdirSync(pasta)
    .filter((n) => n.endsWith(".yaml"))
    .sort();
  if (nomes.length === 0) throw new ErroDoPreparador("a pasta de fichas não tem nenhum .yaml");
  return nomes.map((nome) => ({ nome, texto: readFileSync(path.join(pasta, nome), "utf8") }));
}

/** O que as pastas privadas geram, em memória: caminho relativo (`fichas/x.yaml`, `graus.yaml`) -> texto. */
export function gerarSaidas(privadas: { fichas: string; propostas: string }): Map<string, string> {
  const saidas = new Map<string, string>();
  const vistos = new Set<string>();
  for (const { nome, texto } of lerYamlsDe(privadas.fichas)) {
    // O contrato confere antes de qualquer saída; o erro nomeia o arquivo e a regra, nunca o texto.
    const ficha = interpretarFichaYaml(texto, nome);
    if (vistos.has(ficha.slug)) throw new ErroDoPreparador(`ficha repetida: ${ficha.slug}`);
    vistos.add(ficha.slug);
    const bruta = lerYaml(texto) as Record<string, unknown>;
    const saida: Record<string, unknown> = {};
    for (const chave of CHAVES_DA_FICHA) {
      if (chave === "edicao_consultada")
        saida[chave] =
          ficha.origem_do_rascunho === "consulta-direta"
            ? ficha.edicao_consultada
            : edicaoDerivada(bruta.editora, bruta.ano);
      else if (bruta[chave] !== undefined) saida[chave] = bruta[chave];
    }
    saidas.set(`${PASTA_DAS_FICHAS}/${ficha.slug}.yaml`, escreverYaml(saida, ESCREVER));
  }

  const entradas: Record<string, unknown>[] = [];
  const nomesDeProposta = readdirSync(privadas.propostas)
    .filter((n) => n.endsWith(".yaml"))
    .sort();
  if (nomesDeProposta.length === 0)
    throw new ErroDoPreparador("a pasta de propostas não tem nenhum .yaml");
  for (const nome of nomesDeProposta) {
    const texto = readFileSync(path.join(privadas.propostas, nome), "utf8");
    const { propostas, erros } = interpretarPropostasYaml(texto, nome);
    if (erros.length > 0)
      throw new ErroContrato(
        `propostas fora do contrato (${erros.length}): ${erros.map((e) => `${e.afirmacao ?? `entrada ${e.indice}`} (${nome})`).join(", ")}`,
      );
    const brutas = lerYaml(texto) as Record<string, unknown>[];
    brutas.forEach((b, i) => {
      const p = propostas[i];
      if (!p) return;
      const saida: Record<string, unknown> = {};
      for (const chave of [
        "afirmacao",
        "texto",
        "grau_proposto",
        "justificativa",
        "citacoes",
        "sem_citacao",
        "motivo",
      ])
        if (b[chave] !== undefined) saida[chave] = b[chave];
      entradas.push(saida);
    });
  }
  const ids = new Set<string>();
  for (const e of entradas) {
    const id = String(e.afirmacao);
    if (ids.has(id)) throw new ErroDoPreparador(`proposta repetida: ${id}`);
    ids.add(id);
  }
  saidas.set(ARQUIVO_DOS_GRAUS, escreverYaml(entradas, ESCREVER));
  return saidas;
}

/**
 * O lock que as saídas pedem, subindo a `revisao` só do arquivo cujo conteúdo mudou (e nunca descendo). Um arquivo que ENTRA num lock
 * que já existia (ficha nova, ou ficha que volta de `retiradas`) nasce com a revisão MAIOR que a `geracao` anterior, e a `geracao`
 * (a maior revisão já atribuída, que não desce nem quando o arquivo de maior revisão sai) sobe junto: é isso que permite ao
 * carregador reconhecer, só pelo lock, que um build antigo é mais antigo que o banco.
 */
export function montarLock(saidas: Map<string, string>, anterior: LockIa | null): LockIa {
  const arquivos: LockIa["arquivos"] = {};
  const novos: string[] = [];
  let maior = anterior?.geracao ?? 0;
  for (const nome of [...saidas.keys()].sort()) {
    const texto = saidas.get(nome) as string;
    const bytes = Buffer.byteLength(texto, "utf8");
    const hash = sha256(texto);
    const antes = anterior?.arquivos[nome];
    if (!antes) {
      novos.push(nome);
      arquivos[nome] = { sha256: hash, bytes, revisao: 0 };
      continue;
    }
    const revisao = antes.sha256 === hash ? antes.revisao : antes.revisao + 1;
    maior = Math.max(maior, revisao);
    arquivos[nome] = { sha256: hash, bytes, revisao };
  }
  const revisaoDosNovos = anterior ? maior + 1 : 1;
  for (const nome of novos) (arquivos[nome] as { revisao: number }).revisao = revisaoDosNovos;
  return {
    orcamento_arquivo_bytes: anterior?.orcamento_arquivo_bytes ?? 262_144,
    orcamento_total_bytes: anterior?.orcamento_total_bytes ?? 524_288,
    teto_fichas: anterior?.teto_fichas ?? 50,
    teto_graus: anterior?.teto_graus ?? 80,
    retiradas: anterior?.retiradas ?? [],
    geracao: novos.length > 0 ? revisaoDosNovos : Math.max(maior, 1),
    arquivos,
  };
}

export const textoDoLock = (lock: LockIa): string => `${JSON.stringify(lock, null, 2)}\n`;

export type OpcoesDoPreparador = {
  fichas: string;
  propostas: string;
  reservados: string[];
  saida: string;
  lock: string;
  verificar: boolean;
  travar: boolean;
  /** Valida os arquivos publicados e grava somente o lock, sem reescrever YAMLs. */
  somenteLock?: boolean;
};

/** Roda o preparador. Devolve as linhas a imprimir; lança `ErroDoPreparador` (ou de contrato) quando recusa, sem escrever nada. */
export function prepararPublicacaoIa(o: OpcoesDoPreparador): string[] {
  const saidas = o.somenteLock
    ? new Map(
        arquivosEmDisco(o.saida).map((nome) => [
          nome,
          readFileSync(path.join(o.saida, nome), "utf8"),
        ]),
      )
    : gerarSaidas({ fichas: o.fichas, propostas: o.propostas });
  if (o.somenteLock) {
    const slugs = new Set<string>();
    for (const [nome, texto] of saidas) {
      if (nome.startsWith(`${PASTA_DAS_FICHAS}/`)) {
        const ficha = interpretarFichaYaml(texto, nome);
        if (nome !== `${PASTA_DAS_FICHAS}/${ficha.slug}.yaml` || slugs.has(ficha.slug))
          throw new ErroDoPreparador(`arquivo ${nome}: slug divergente ou repetido`);
        slugs.add(ficha.slug);
      } else interpretarPropostasYaml(texto, nome);
    }
  }
  const reservados = o.reservados.map((caminho, i) => {
    if (!existsSync(caminho)) throw new ErroDoPreparador(`arquivo reservado ${i + 1} não existe`);
    return { numero: i + 1, texto: readFileSync(caminho, "utf8") };
  });
  const vazamentos = acharVazamentos(
    [...saidas.entries()].map(([nome, texto]) => ({ nome, texto })),
    reservados,
  );
  if (vazamentos.length > 0)
    throw new ErroDoPreparador(
      `a saída tem ${vazamentos.length} vazamento(s) e nada foi escrito:\n${vazamentos
        .slice(0, 50)
        .map((v) => `  ${descreverVazamento(v)}`)
        .join("\n")}`,
    );

  if (o.somenteLock) {
    const anterior = existsSync(o.lock) ? lerLockIa(o.lock) : null;
    const lock = montarLock(saidas, anterior);
    const resultado = verificarPublicacaoIa(o.saida, lock);
    writeFileSync(o.lock, textoDoLock(lock), "utf8");
    return [
      `lock gravado: ${resultado.fichas} fichas, ${resultado.arquivos.length} arquivo(s), soma ${resultado.somaBytes} bytes de ${lock.orcamento_total_bytes} (orçamento)`,
    ];
  }

  if (o.verificar) {
    const diferentes: string[] = [];
    for (const [nome, texto] of saidas) {
      const alvo = path.join(o.saida, nome);
      if (!existsSync(alvo) || readFileSync(alvo, "utf8") !== texto) diferentes.push(nome);
    }
    const emDisco = existsSync(o.saida)
      ? [
          ...(existsSync(path.join(o.saida, PASTA_DAS_FICHAS))
            ? readdirSync(path.join(o.saida, PASTA_DAS_FICHAS)).map(
                (n) => `${PASTA_DAS_FICHAS}/${n}`,
              )
            : []),
          ...(existsSync(path.join(o.saida, ARQUIVO_DOS_GRAUS)) ? [ARQUIVO_DOS_GRAUS] : []),
        ]
      : [];
    for (const nome of emDisco)
      if (!saidas.has(nome)) diferentes.push(`${nome} (sobra no produto)`);
    if (diferentes.length > 0)
      throw new ErroDoPreparador(
        `o produto difere do que as pastas privadas gerariam em ${diferentes.length} arquivo(s): ${diferentes.join(", ")}`,
      );
    return [`OK ${saidas.size} arquivo(s) idênticos ao que as pastas privadas geram`];
  }

  // Escrita: a pasta das fichas é refeita do zero (nenhum arquivo velho sobra).
  mkdirSync(path.join(o.saida, PASTA_DAS_FICHAS), { recursive: true });
  for (const n of readdirSync(path.join(o.saida, PASTA_DAS_FICHAS)))
    rmSync(path.join(o.saida, PASTA_DAS_FICHAS, n));
  for (const [nome, texto] of saidas) writeFileSync(path.join(o.saida, nome), texto, "utf8");
  const linhas = [`gerados ${saidas.size} arquivo(s) em ${path.basename(o.saida)}`];
  if (o.travar) {
    let anterior: LockIa | null = null;
    if (existsSync(o.lock)) {
      try {
        anterior = lerLockIa(o.lock);
      } catch (erro) {
        if (!(erro instanceof ErroPublicacaoIa)) throw erro;
        throw new ErroDoPreparador(
          "o lock existente está fora do formato: corrija antes de travar",
        );
      }
    }
    const lock = montarLock(saidas, anterior);
    writeFileSync(o.lock, textoDoLock(lock), "utf8");
    const soma = Object.values(lock.arquivos).reduce((s, a) => s + a.bytes, 0);
    linhas.push(
      `lock gravado: ${Object.keys(lock.arquivos).length} arquivo(s), soma ${soma} bytes de ${lock.orcamento_total_bytes} (orçamento)`,
    );
  }
  return linhas;
}

export function lerOpcoes(argv: string[]): OpcoesDoPreparador {
  const valores = (nome: string): string[] =>
    argv.flatMap((a, i) => {
      if (a !== nome) return [];
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) throw new ErroDoPreparador(`${nome} pede um valor`);
      return [path.resolve(v)];
    });
  const um = (nome: string): string | undefined => valores(nome)[0];
  const fichas = um("--fichas");
  const propostas = um("--propostas");
  const somenteLock =
    !fichas && !propostas && argv.includes("--travar") && !argv.includes("--verificar");
  if ((!fichas || !propostas) && !somenteLock)
    throw new ErroDoPreparador(
      "Uso: acervo:ia:preparar --fichas <pasta> --propostas <pasta> [--reservado <arquivo>]... [--verificar | --travar]",
    );
  return {
    fichas: fichas ?? path.join(PASTA_IA, PASTA_DAS_FICHAS),
    propostas: propostas ?? PASTA_IA,
    somenteLock,
    reservados: valores("--reservado"),
    saida: um("--saida") ?? PASTA_IA,
    lock: um("--lock") ?? CAMINHO_LOCK_IA,
    verificar: argv.includes("--verificar"),
    travar: argv.includes("--travar"),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    for (const l of prepararPublicacaoIa(lerOpcoes(process.argv.slice(2)))) console.log(l);
    process.exit(0);
  } catch (erro) {
    if (erro instanceof ErroDoPreparador || erro instanceof ErroContrato)
      console.error(erro.message);
    else console.error("acervo:ia:preparar falhou sem mensagem segura");
    process.exit(1);
  }
}
