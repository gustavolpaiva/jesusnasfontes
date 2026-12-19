import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  COMO_LER_GATILHO,
  COMO_LER_TEXTO,
  CONJUNTOS,
  FRASE_D04_NAO_REVISADA,
  fraseD04Revisada,
  LEGENDA_DO_DESENHO,
  METODOS,
  ROTULO_ESTADO_NAO_REVISADA,
  ROTULO_EXTRAIDA,
  ROTULO_INFERIDA_POR_IA,
  ROTULO_NOME_EM_PORTUGUES,
  ROTULO_PARALELA_EXTRAIDA,
  ROTULO_PARALELA_INFERIDA,
  ROTULO_REFERENCIA_CRUZADA,
  ROTULO_REVISADA_POR_IA,
  ROTULO_SEM_FORMA_CONSAGRADA,
  ROTULO_TITULO_PROPOSTO_POR_IA,
  rotuloDeEstadoCorrigida,
  rotuloDeEstadoRevisada,
  rotuloDeNomeOriginal,
  rotuloDeOrigem,
} from "@/modules/mapa/rotulos";

// Rótulos de origem e estado da Ligação (plano 03-03; MAPA-08, D-04, D-16, D-34, D-36): o texto é
// exato, mora UMA vez em modules/mapa/rotulos.ts e os componentes importam a constante, nunca copiam
// (o padrão do rótulo da Fase 2). Nenhum rótulo de IA alega conferência humana que não houve: a
// palavra "verificada" é reservada ao Admin humano e nunca entra em rótulo de IA.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src");
const ROTULOS_TS = join(SRC, "modules", "mapa", "rotulos.ts");
const ROTULO_DA_FASE_2 = "Proposto e revisado por IA (dois modelos), não conferido no livro";

function arquivos(pasta: string): string[] {
  return readdirSync(pasta).flatMap((nome) => {
    const caminho = join(pasta, nome);
    return statSync(caminho).isDirectory() ? arquivos(caminho) : [caminho];
  });
}

// O começo fixo dos rótulos com data e o do nome original não existem como constante própria: são o
// trecho literal que o teste exige morar só em rotulos.ts, como todo texto do contrato.
const REVISADA_PELO_ADMIN_EM = "Revisada pelo Admin em ";
const CORRIGIDA_PELO_ADMIN_EM = "Corrigida pelo Admin em ";
const INFERIDA_REVISADA_PELO_ADMIN_EM = "Inferida, revisada pelo Admin em ";
const NOME_ORIGINAL_KJV = "Nome original (KJV): ";

const TEXTOS_GUARDADOS = [
  ROTULO_EXTRAIDA,
  ROTULO_INFERIDA_POR_IA,
  ROTULO_ESTADO_NAO_REVISADA,
  REVISADA_PELO_ADMIN_EM,
  CORRIGIDA_PELO_ADMIN_EM,
  FRASE_D04_NAO_REVISADA,
  INFERIDA_REVISADA_PELO_ADMIN_EM,
  ROTULO_REFERENCIA_CRUZADA,
  ROTULO_PARALELA_EXTRAIDA,
  ROTULO_PARALELA_INFERIDA,
  ROTULO_NOME_EM_PORTUGUES,
  NOME_ORIGINAL_KJV,
  ROTULO_SEM_FORMA_CONSAGRADA,
  ROTULO_TITULO_PROPOSTO_POR_IA,
  LEGENDA_DO_DESENHO,
  COMO_LER_GATILHO,
  COMO_LER_TEXTO,
  ...Object.values(METODOS),
] as const;

describe("rótulos de origem e estado da Ligação", () => {
  it("o rótulo de origem compõe o prefixo com o conjunto ou o método (D-16)", () => {
    expect(ROTULO_EXTRAIDA).toBe("Extraída · ");
    expect(ROTULO_INFERIDA_POR_IA).toBe("Inferida por IA · ");
    expect(rotuloDeOrigem({ origem: "extraida", conjunto: "OpenBible" })).toBe(
      "Extraída · OpenBible",
    );
    expect(rotuloDeOrigem({ origem: "inferida", metodo: "dois modelos concordaram" })).toBe(
      "Inferida por IA · dois modelos concordaram",
    );
    expect(rotuloDeOrigem({ origem: "extraida", conjunto: CONJUNTOS.theographic })).toBe(
      "Extraída · Theographic",
    );
    expect(rotuloDeOrigem({ origem: "extraida", conjunto: CONJUNTOS.citacaoDoEstudo })).toBe(
      "Extraída · Citação do Estudo",
    );
  });

  it("os três estados da revisão, sem nome de pessoa (D-04, D-06)", () => {
    expect(ROTULO_ESTADO_NAO_REVISADA).toBe("Não revisada por pessoa");
    expect(rotuloDeEstadoRevisada("29/11/2026")).toBe("Revisada pelo Admin em 29/11/2026");
    expect(rotuloDeEstadoCorrigida("29/11/2026")).toBe("Corrigida pelo Admin em 29/11/2026");
  });

  it("a leitura somada das duas partes reproduz a frase de D-04", () => {
    expect(FRASE_D04_NAO_REVISADA).toBe("Inferida por IA, não revisada por pessoa");
    expect(fraseD04Revisada("29/11/2026")).toBe("Inferida, revisada pelo Admin em 29/11/2026");
    // A parte de origem sem o método, mais a parte de estado como oração corrida, é a frase de D-04.
    const origemSemMetodo = ROTULO_INFERIDA_POR_IA.slice(0, -" · ".length);
    const comoOrracao = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);
    expect(`${origemSemMetodo}, ${comoOrracao(ROTULO_ESTADO_NAO_REVISADA)}`).toBe(
      FRASE_D04_NAO_REVISADA,
    );
    const inferida = origemSemMetodo.split(" ")[0];
    expect(`${inferida}, ${comoOrracao(rotuloDeEstadoRevisada("29/11/2026"))}`).toBe(
      fraseD04Revisada("29/11/2026"),
    );
  });

  it("D-34: a referência cruzada do OpenBible nunca é paralela", () => {
    expect(ROTULO_REFERENCIA_CRUZADA).toBe("Referência cruzada (extraída)");
    expect(ROTULO_PARALELA_EXTRAIDA).toBe("Paralela (extraída)");
    expect(ROTULO_PARALELA_INFERIDA).toBe("Paralela (inferida por IA)");
    const doOpenBible = [
      ROTULO_REFERENCIA_CRUZADA,
      rotuloDeOrigem({ origem: "extraida", conjunto: CONJUNTOS.openBible }),
    ];
    for (const rotulo of doOpenBible) expect(rotulo).not.toContain("Paralela");
    // A paralela extraída é só a do evento do Theographic; a inferida, só a da harmonia (D-34).
    expect(ROTULO_PARALELA_EXTRAIDA).not.toContain("IA");
    expect(ROTULO_PARALELA_INFERIDA).toContain("IA");
  });

  it("D-36: o nome em português, o nome original e a ausência de forma consagrada", () => {
    expect(ROTULO_NOME_EM_PORTUGUES).toBe(
      "Nome em português proposto e revisado por IA (dois modelos), não revisado por pessoa",
    );
    expect(rotuloDeNomeOriginal("Pilate")).toBe("Nome original (KJV): Pilate");
    expect(ROTULO_SEM_FORMA_CONSAGRADA).toBe(
      "Sem forma consagrada em português; mostramos o nome original.",
    );
  });

  it("o título da Passagem, a legenda do desenho e o como ler (UI-SPEC)", () => {
    expect(ROTULO_TITULO_PROPOSTO_POR_IA).toBe("(título proposto por IA)");
    expect(LEGENDA_DO_DESENHO).toBe(
      "Linha cheia: ligação extraída. Linha tracejada: ligação inferida por IA.",
    );
    expect(COMO_LER_GATILHO).toBe("Como ler os rótulos de origem");
    expect(COMO_LER_TEXTO).toBe(
      "Extraída: a ligação está escrita num conjunto de dados aberto, como está lá. Inferida por IA: um modelo de IA propôs a ligação e nenhuma pessoa a conferiu, salvo onde o rótulo diz que o Admin a revisou ou corrigiu. Nenhuma ligação é marcada como revisada sem que uma pessoa a tenha revisado. Nomes e títulos em português vêm de tradução feita por IA. “Referência cruzada” não quer dizer que as duas Passagens contam o mesmo episódio; “Paralela” quer.",
    );
  });

  it("métodos e conjuntos são listas fechadas (UI-SPEC)", () => {
    expect(METODOS).toEqual({
      tema: "dois modelos concordaram",
      harmonia: "Harmonia de Robertson, 1922",
      nome: "nome traduzido",
      grupoGrego: "associação de palavra",
    });
    expect(CONJUNTOS).toEqual({
      openBible: "OpenBible",
      theographic: "Theographic",
      citacaoDoEstudo: "Citação do Estudo",
    });
  });

  it("o rótulo da Fonte só revisada por IA é o da Fase 2, re-exportado sem cópia (D-25)", () => {
    expect(ROTULO_REVISADA_POR_IA).toBe(ROTULO_DA_FASE_2);
    const comOTexto = arquivos(SRC).filter((c) =>
      readFileSync(c, "utf8").includes(ROTULO_DA_FASE_2),
    );
    expect(comOTexto.map((c) => c.slice(SRC.length + 1))).toEqual([
      join("modules", "acervo", "rotulo-revisada-por-ia.ts"),
    ]);
  });

  it("nenhum rótulo de IA contém a palavra reservada ao Admin humano (D-04)", () => {
    const rotulosDeIa = [
      ROTULO_INFERIDA_POR_IA,
      ROTULO_ESTADO_NAO_REVISADA,
      ROTULO_PARALELA_INFERIDA,
      ROTULO_NOME_EM_PORTUGUES,
      ROTULO_TITULO_PROPOSTO_POR_IA,
      ROTULO_REVISADA_POR_IA,
      FRASE_D04_NAO_REVISADA,
      rotuloDeOrigem({ origem: "inferida", metodo: METODOS.grupoGrego }),
      rotuloDeEstadoRevisada("29/11/2026"),
      fraseD04Revisada("29/11/2026"),
    ];
    for (const rotulo of rotulosDeIa) expect(rotulo.toLowerCase()).not.toContain("verificad");
  });

  it("a lista de textos guardados é não vazia e sem repetidos", () => {
    for (const texto of TEXTOS_GUARDADOS) expect(texto.length).toBeGreaterThan(0);
    expect(new Set(TEXTOS_GUARDADOS).size).toBe(TEXTOS_GUARDADOS.length);
  });

  it("cada texto tem uma definição só em rotulos.ts e não aparece em mais nenhum arquivo de src", () => {
    const fonte = readFileSync(ROTULOS_TS, "utf8");
    const fora = arquivos(SRC).filter((c) => c !== ROTULOS_TS);
    for (const texto of TEXTOS_GUARDADOS) {
      expect(fonte.split(texto).length - 1, `definições de ${JSON.stringify(texto)}`).toBe(1);
      const copiados = fora.filter((c) => readFileSync(c, "utf8").includes(texto));
      expect(copiados, `cópia de ${JSON.stringify(texto)}`).toEqual([]);
    }
  });

  it("controle positivo: o detector reprova um componente que copia o prefixo (T-03-06)", () => {
    // O componente falso nasce numa pasta temporária, nunca dentro de src (18/12/2026): outro arquivo de teste, em paralelo,
    // varre a árvore real e lia o arquivo no instante em que este o apagava (ENOENT). O detector varre src e a pasta juntos.
    const temporaria = mkdtempSync(join(tmpdir(), "jnf-rotulos-"));
    const copiado = join(temporaria, "modules", "mapa", "componente-que-copia.ts");
    mkdirSync(dirname(copiado), { recursive: true });
    writeFileSync(copiado, `export const COPIA = "${ROTULO_EXTRAIDA}OpenBible";\n`);
    try {
      const copias = [...arquivos(SRC), ...arquivos(temporaria)]
        .filter((c) => c !== ROTULOS_TS)
        .filter((c) => readFileSync(c, "utf8").includes(ROTULO_EXTRAIDA));
      // O detector viu o componente que copiou: com ele no lugar, o teste de cima reprova.
      expect(copias).toEqual([copiado]);
    } finally {
      rmSync(temporaria, { recursive: true, force: true });
    }
  });
});
