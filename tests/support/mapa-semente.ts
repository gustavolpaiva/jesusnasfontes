import type pg from "pg";
import { PORTA_BANCO_LOCAL } from "./banco-local";

// Semente única do Mapa para os testes de integração e de e2e das telas (plano 03-35, D-23). Um só lugar desenha os
// cenários nomeados do contrato de interface (03-UI-SPEC), para que nenhuma tela invente os seus nem digite id à mão:
// os testes importam `CENARIOS` e `ELEMENTOS`.
//
// O que ela supõe: o texto dos quatro evangelhos da edição exibida (n4) já está no banco (`semearTexto` com os livros 40 a
// 43). Ela NÃO baixa nada, NÃO usa rede e NÃO copia dado real de terceiro: só reescreve o texto de poucos versículos com
// uma frase curta de teste, marcada com o prefixo "[teste]", e insere linhas sintéticas (ids com o prefixo `teste-`).
// Roda pelo papel de carga (ou do dono) do banco descartável local; é idempotente (segunda chamada não muda contagem).
//
// Recusa explícita (T-03-50): nunca contra ALVO_BANCO=neon, nunca contra destino que não seja o contêiner local de teste.

// ───────────────────────── chaves BBCCCVVV ─────────────────────────

const chave = (livro: number, capitulo: number, versiculo: number) =>
  livro * 1_000_000 + capitulo * 1_000 + versiculo;

const MT = 40;
const MC = 41;
const LC = 42;
const JO = 43;

// ───────────────────────── os cenários nomeados ─────────────────────────

/** Os lemas gregos de teste (NFC): só viajam como id e rótulo transliterado, nunca como texto de versículo. */
const LEMA_AGAPE = "ἀγάπη".normalize("NFC");
const LEMA_PHILEO = "φιλέω".normalize("NFC");

/** Um Nó de teste e seu nome em português, como os testes o procuram. */
type NoDeTeste = { id: string; nome: string };

export const CENARIOS = {
  /** "amor" separa dois lemas; Jo 21:15-17 aparece nos dois grupos; Jo 13:34 só no primeiro e Jo 11:3 só no segundo. */
  amorSeparaDoisLemas: {
    termo: "amor",
    lemas: {
      agape: { id: LEMA_AGAPE, transliteracao: "agape", glosa: "amor" },
      phileo: { id: LEMA_PHILEO, transliteracao: "phileo", glosa: "afeição" },
    },
    versiculosNosDoisGrupos: [chave(JO, 21, 15), chave(JO, 21, 16), chave(JO, 21, 17)],
    referenciaNosDoisGrupos: "Jo 21:15-17",
    soAgape: chave(JO, 13, 34),
    soPhileo: chave(JO, 11, 3),
  },
  /** Palavra com versículo no banco mas sem nenhuma linha no dicionário: lista única por Passagem. */
  palavraForaDoDicionario: {
    termo: "pastor",
    versiculo: chave(JO, 10, 11),
    referencia: "Jo 10:11",
  },
  /** Versículo que casa "amor" mas que não consta do texto grego crítico: vai a "Outros versículos" com a nota. */
  versiculoAusenteDoGregoCritico: {
    termo: "amor",
    versiculo: chave(MT, 17, 21),
    referencia: "Mt 17:21",
  },
  /** Fala parcial (Jesus pergunta e Pedro responde no mesmo versículo). */
  falaParcial: {
    versiculo: chave(JO, 21, 15),
    referencia: "Jo 21:15",
  },
  /** Passagem sem nenhuma Ligação (extraída ou inferida, visível ou não). */
  passagemSemLigacao: {
    inicio: chave(MT, 20, 1),
    fim: chave(MT, 20, 4),
    referencia: "Mt 20:1-4",
  },
  /** Passagem em que toda Ligação visível é inferida (nenhuma extraída). */
  passagemSoComInferidas: {
    inicio: chave(MC, 4, 35),
    fim: chave(MC, 4, 41),
    referencia: "Mc 4:35-41",
  },
  /** Tema cujas únicas Ligações têm `exibir = false`: some de lista e de Explorar, e o nó responde 404. */
  temaEscondido: {
    id: "teste-tema-escondido",
    nome: "Tema escondido (teste)",
    passagem: { inicio: chave(LC, 5, 1), fim: chave(LC, 5, 11), referencia: "Lc 5:1-11" },
  },
  /** Nó com 45 Ligações visíveis, todas de versículos soltos (nunca contíguos): a lista pagina de 40 em 40. */
  noCom45Ligacoes: {
    tipo: "pessoa",
    id: "teste-pessoa-45",
    nome: "Pessoa de teste com 45 ligações",
    total: 45,
  },
} as const;

/** A Passagem com todos os seis grupos, e os nós e seções que as telas procuram. */
export const ELEMENTOS = {
  passagemCompleta: {
    inicio: chave(MT, 14, 13),
    fim: chave(MT, 14, 21),
    referencia: "Mt 14:13-21",
    paralelas: [
      { inicio: chave(MC, 6, 30), fim: chave(MC, 6, 44), referencia: "Mc 6:30-44" },
      { inicio: chave(LC, 9, 10), fim: chave(LC, 9, 17), referencia: "Lc 9:10-17" },
      { inicio: chave(JO, 6, 1), fim: chave(JO, 6, 13), referencia: "Jo 6:1-13" },
    ],
    referenciasCruzadas: [
      { inicio: chave(MT, 15, 32), fim: chave(MT, 15, 39), votos: 30 },
      { inicio: chave(MC, 8, 1), fim: chave(MC, 8, 9), votos: 1 },
    ],
  },
  secoes: {
    cincoMil: {
      id: "teste-multiplicacao-dos-paes",
      tituloPt: "A multiplicação dos pães (teste)",
      tituloEn: "The feeding of the multitude (test)",
    },
    tempestade: {
      id: "teste-tempestade-acalmada",
      tituloPt: "A tempestade acalmada (teste)",
      tituloEn: "The storm calmed (test)",
    },
  },
  evento: {
    id: "teste-evento-multiplicacao-dos-paes",
    tituloPt: "A multiplicação dos pães (evento de teste)",
  },
  pessoas: {
    jesus: { id: "teste-jesus", nome: "Jesus" } satisfies NoDeTeste,
    andre: { id: "teste-andre", nome: "André" } satisfies NoDeTeste,
  },
  lugares: {
    betsaida: { id: "teste-betsaida", nome: "Betsaida" } satisfies NoDeTeste,
  },
  temas: {
    providencia: { id: "teste-tema-providencia", nome: "Providência (teste)" } satisfies NoDeTeste,
    confianca: { id: "teste-tema-confianca", nome: "Confiança (teste)" } satisfies NoDeTeste,
    /**
     * O Tema das Ligações que os specs da fila do Admin semeiam por conta própria (03-68). Sem Ligação na semente: a
     * Providência tem a contagem exata afirmada pelo spec do nó e pelo da Passagem, e Ligações semeadas por outros specs
     * em cima dela mudavam o resultado conforme a ordem em que os arquivos rodavam no mesmo banco.
     */
    fila: { id: "teste-tema-da-fila", nome: "Tema da fila (teste)" } satisfies NoDeTeste,
  },
  /** O prefixo que marca todo texto de versículo reescrito pela semente. */
  prefixoDoTexto: "[teste]",
} as const;

// ───────────────────────── o texto de teste dos versículos ─────────────────────────

const TEXTOS: ReadonlyArray<readonly [number, string]> = [
  [
    chave(JO, 21, 15),
    "Simão, tens mais amor por mim do que estes? Sim, Senhor, tu sabes que te tenho amor.",
  ],
  [chave(JO, 21, 16), "Simão, tens amor por mim? Sim, Senhor, tu sabes que te tenho amor."],
  [
    chave(JO, 21, 17),
    "Simão, tens amor por mim? Senhor, tu sabes tudo, tu sabes que te tenho amor.",
  ],
  [chave(JO, 13, 34), "Um mandamento novo vos dou: que tenhais amor uns pelos outros."],
  [chave(JO, 11, 3), "Senhor, aquele de quem tens amor está doente."],
  [chave(JO, 10, 11), "Eu sou o bom pastor; o bom pastor dá a vida pelas ovelhas."],
  [chave(MT, 17, 21), "Este versículo de teste não consta do texto grego crítico, e fala de amor."],
];

/** Falas (D-10): jesus, parcial ou nao, por versículo. */
const FALAS: ReadonlyArray<readonly [number, "jesus" | "parcial" | "nao"]> = [
  [chave(JO, 21, 15), "parcial"],
  [chave(JO, 21, 16), "parcial"],
  [chave(JO, 21, 17), "parcial"],
  [chave(JO, 13, 34), "jesus"],
  [chave(JO, 11, 3), "nao"],
  [chave(JO, 10, 11), "jesus"],
  [chave(MT, 17, 21), "nao"],
  [chave(MT, 14, 16), "jesus"],
];

/** Os versículos com cada lema (o "amor" dos dois grupos de Jo 21:15-17 e os dois grupos de um só). */
const VERSICULO_LEMA: ReadonlyArray<readonly [number, string]> = [
  [chave(JO, 21, 15), LEMA_AGAPE],
  [chave(JO, 21, 15), LEMA_PHILEO],
  [chave(JO, 21, 16), LEMA_AGAPE],
  [chave(JO, 21, 16), LEMA_PHILEO],
  [chave(JO, 21, 17), LEMA_AGAPE],
  [chave(JO, 21, 17), LEMA_PHILEO],
  [chave(JO, 13, 34), LEMA_AGAPE],
  [chave(JO, 11, 3), LEMA_PHILEO],
];

/** Os versículos que a semente precisa que existam no banco (a chave estrangeira das linhas acima e do evento). */
const VERSICULOS_DO_EVENTO = [
  chave(MT, 14, 13),
  chave(MC, 6, 32),
  chave(LC, 9, 10),
  chave(JO, 6, 1),
];

const AUSENTE_DO_GREGO = [chave(MT, 17, 21)];

/**
 * Os 45 versículos soltos do nó de teste, nunca contíguos e fora de toda Passagem dos outros cenários: do capítulo 1 ao 12 de
 * cada evangelho, no versículo 14 (Mateus, Marcos e João) ou 20 (Lucas), todos existentes em qualquer edição.
 */
function versiculosDoNoGrande(): number[] {
  const versiculoDe = [14, 14, 20, 14];
  const chaves: number[] = [];
  for (let i = 0; i < CENARIOS.noCom45Ligacoes.total; i += 1) {
    chaves.push(chave(MT + (i % 4), 1 + Math.floor(i / 4), versiculoDe[i % 4] as number));
  }
  return chaves;
}

// ───────────────────────── a recusa de alvo ─────────────────────────

/**
 * T-03-50: a semente é só do banco descartável local. Recusa quando o ambiente aponta para o Neon (`ALVO_BANCO=neon`) e
 * quando o destino EFETIVO do cliente (como o driver o interpretou, sem conectar) não é o contêiner local de teste.
 */
export function assegurarAlvoDaSemente(cliente: pg.Client): void {
  if (process.env.ALVO_BANCO === "neon") {
    throw new Error("Recusado: a semente do Mapa não roda contra ALVO_BANCO=neon.");
  }
  const { host, port } = cliente as unknown as { host?: unknown; port?: unknown };
  if (!["127.0.0.1", "localhost"].includes(String(host)) || Number(port) !== PORTA_BANCO_LOCAL) {
    throw new Error("Recusado: a semente do Mapa só roda no banco descartável do contêiner local.");
  }
}

// ───────────────────────── a semente ─────────────────────────

type LinhaDeLigacao = {
  chave: string;
  tipo: "paralela" | "referencia_cruzada" | "pessoa" | "lugar" | "tema";
  a: readonly [number, number];
  b:
    | { tipo: "passagem"; inicio: number; fim: number }
    | { tipo: "pessoa" | "lugar" | "tema" | "pericope"; id: string };
  origem: "extraida" | "inferida";
  metodo: string;
  votos?: number;
  evento?: string;
  estado?: "nao_revisada" | "confirmada" | "corrigida" | "removida";
  valorAnterior?: Record<string, string>;
  exibir?: boolean;
};

const EXTRAIDA_THEOGRAPHIC = { origem: "extraida", metodo: "theographic" } as const;
const INFERIDA_TEMA = { origem: "inferida", metodo: "tema-dois-modelos" } as const;
const INFERIDA_ROBERTSON = { origem: "inferida", metodo: "robertson-1922" } as const;

function ligacoesDaSemente(): LinhaDeLigacao[] {
  const cinco = ELEMENTOS.passagemCompleta;
  const aCinco = [cinco.inicio, cinco.fim] as const;
  const tempestade = CENARIOS.passagemSoComInferidas;
  const aTempestade = [tempestade.inicio, tempestade.fim] as const;
  const escondido = CENARIOS.temaEscondido.passagem;
  const aEscondido = [escondido.inicio, escondido.fim] as const;
  const provid = ELEMENTOS.temas.providencia.id;
  const linhas: LinhaDeLigacao[] = [];

  // Passagem com os seis grupos: paralelas extraídas (do evento), referências cruzadas, Pessoas, Lugar e Tema.
  cinco.paralelas.forEach((p, i) => {
    linhas.push({
      chave: `semente-paralela-cinco-mil-${i + 1}`,
      tipo: "paralela",
      a: aCinco,
      b: { tipo: "passagem", inicio: p.inicio, fim: p.fim },
      evento: ELEMENTOS.evento.id,
      ...EXTRAIDA_THEOGRAPHIC,
    });
  });
  cinco.referenciasCruzadas.forEach((r, i) => {
    linhas.push({
      chave: `semente-referencia-cinco-mil-${i + 1}`,
      tipo: "referencia_cruzada",
      a: aCinco,
      b: { tipo: "passagem", inicio: r.inicio, fim: r.fim },
      votos: r.votos,
      origem: "extraida",
      metodo: "openbible-referencias",
    });
  });
  for (const pessoa of [ELEMENTOS.pessoas.jesus, ELEMENTOS.pessoas.andre]) {
    linhas.push({
      chave: `semente-pessoa-cinco-mil-${pessoa.id}`,
      tipo: "pessoa",
      a: aCinco,
      b: { tipo: "pessoa", id: pessoa.id },
      ...EXTRAIDA_THEOGRAPHIC,
    });
  }
  linhas.push({
    chave: "semente-lugar-cinco-mil-betsaida",
    tipo: "lugar",
    a: aCinco,
    b: { tipo: "lugar", id: ELEMENTOS.lugares.betsaida.id },
    ...EXTRAIDA_THEOGRAPHIC,
  });
  linhas.push({
    chave: "semente-tema-cinco-mil-providencia",
    tipo: "tema",
    a: aCinco,
    b: { tipo: "tema", id: provid },
    ...INFERIDA_TEMA,
  });

  // Passagem só com inferidas: paralela da seção de Robertson (não revisada), Tema confirmado, Tema corrigido; e, fora do
  // alcance do Estudante, um Tema removido pelo Admin.
  linhas.push({
    chave: "semente-paralela-tempestade-robertson",
    tipo: "paralela",
    a: aTempestade,
    b: { tipo: "pericope", id: ELEMENTOS.secoes.tempestade.id },
    ...INFERIDA_ROBERTSON,
  });
  linhas.push({
    chave: "semente-tema-tempestade-confirmada",
    tipo: "tema",
    a: aTempestade,
    b: { tipo: "tema", id: ELEMENTOS.temas.confianca.id },
    estado: "confirmada",
    ...INFERIDA_TEMA,
  });
  linhas.push({
    chave: "semente-tema-tempestade-corrigida",
    tipo: "tema",
    a: aTempestade,
    b: { tipo: "tema", id: provid },
    estado: "corrigida",
    valorAnterior: { b_id: ELEMENTOS.temas.confianca.id },
    ...INFERIDA_TEMA,
  });
  linhas.push({
    chave: "semente-tema-tempestade-removida",
    tipo: "tema",
    a: aTempestade,
    b: { tipo: "tema", id: provid },
    estado: "removida",
    ...INFERIDA_TEMA,
  });

  // Tema escondido: toda Ligação dele tem `exibir = false`. Uma Ligação extraída escondida também (Pessoa).
  linhas.push({
    chave: "semente-tema-escondido-1",
    tipo: "tema",
    a: aEscondido,
    b: { tipo: "tema", id: CENARIOS.temaEscondido.id },
    exibir: false,
    ...INFERIDA_TEMA,
  });
  linhas.push({
    chave: "semente-pessoa-escondida-1",
    tipo: "pessoa",
    a: aEscondido,
    b: { tipo: "pessoa", id: ELEMENTOS.pessoas.andre.id },
    exibir: false,
    ...EXTRAIDA_THEOGRAPHIC,
  });

  // O nó com 45 Ligações visíveis: um versículo solto cada.
  versiculosDoNoGrande().forEach((v, i) => {
    linhas.push({
      chave: `semente-no45-${String(i + 1).padStart(2, "0")}`,
      tipo: "pessoa",
      a: [v, v],
      b: { tipo: "pessoa", id: CENARIOS.noCom45Ligacoes.id },
      ...EXTRAIDA_THEOGRAPHIC,
    });
  });

  return linhas;
}

const COLUNAS_DA_LIGACAO = [
  "tipo",
  "a_inicio",
  "a_fim",
  "b_tipo",
  "b_id",
  "b_inicio",
  "b_fim",
  "origem",
  "conjunto_ou_metodo",
  "versao_do_dado",
  "votos",
  "evento_id",
  "estado_revisao",
  "revisado_em",
  "valor_anterior",
  "exibir",
  "chave_natural",
] as const;

const SQL_LIGACAO = `insert into acervo.mapa_ligacao (${COLUNAS_DA_LIGACAO.join(", ")})
  values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
          case when $13 = 'nao_revisada' then null else now() end, $14::jsonb, $15, $16)
  on conflict (chave_natural) do nothing`;

/** As chaves de versículo que a semente reescreve ou referencia e que têm de existir (texto da edição exibida já carregado). */
function versiculosExigidos(): number[] {
  const todos = new Set<number>([
    ...TEXTOS.map(([v]) => v),
    ...FALAS.map(([v]) => v),
    ...VERSICULO_LEMA.map(([v]) => v),
    ...AUSENTE_DO_GREGO,
    ...VERSICULOS_DO_EVENTO,
  ]);
  return [...todos].sort((a, b) => a - b);
}

/**
 * Semeia o Mapa de teste: texto de poucos versículos, falas, lemas e pares, ausentes do grego crítico, dicionário, seções
 * (com os quatro evangelhos como paralelas), evento, Pessoas, Lugar, Temas e as Ligações dos cenários. Idempotente.
 * O cliente é o do papel de carga (ou do dono) do banco descartável local.
 */
export async function semearMapa(cliente: pg.Client): Promise<void> {
  assegurarAlvoDaSemente(cliente);

  const exigidos = versiculosExigidos();
  const presentes = await cliente.query<{ id: number }>(
    `select v.id
       from acervo.versiculo v
       join acervo.texto_versiculo t on t.versiculo_id = v.id and t.texto_id = 'blivre-n4'
      where v.id = any($1::int[])`,
    [exigidos],
  );
  const achados = new Set(presentes.rows.map((r) => r.id));
  const faltam = exigidos.filter((v) => !achados.has(v));
  if (faltam.length > 0) {
    throw new Error(
      `semearMapa: faltam versículos do texto da edição exibida (${faltam.join(", ")}); carregue os evangelhos antes (semearTexto, livros 40 a 43).`,
    );
  }

  await cliente.query("begin");
  try {
    await cliente.query("select pg_advisory_xact_lock(hashtext('jnf-mapa-semente'))");

    // O texto de teste. Notas, acréscimos e referências cruzadas do arquivo de origem deixam de valer para o texto novo.
    for (const [versiculo, frase] of TEXTOS) {
      await cliente.query(
        `update acervo.texto_versiculo
            set conteudo = $2, adicionados = '[]'::jsonb, notas = '[]'::jsonb, refs = '[]'::jsonb
          where texto_id = 'blivre-n4' and versiculo_id = $1`,
        [versiculo, `${ELEMENTOS.prefixoDoTexto} ${frase}`],
      );
    }

    // Lemas, versículo-lema, dicionário, falas e os ausentes do grego crítico.
    for (const lema of Object.values(CENARIOS.amorSeparaDoisLemas.lemas)) {
      await cliente.query(
        `insert into acervo.mapa_lema (id, transliteracao, glosa_pt) values ($1, $2, $3) on conflict (id) do nothing`,
        [lema.id, lema.transliteracao, lema.glosa],
      );
      await cliente.query(
        `insert into acervo.mapa_dicionario (familia_id, lexema, lema_id, cobertura)
         values ('amor', 'amor', $1, 0.95) on conflict do nothing`,
        [lema.id],
      );
    }
    for (const [versiculo, lema] of VERSICULO_LEMA) {
      await cliente.query(
        `insert into acervo.mapa_versiculo_lema (versiculo_id, lema_id) values ($1, $2) on conflict do nothing`,
        [versiculo, lema],
      );
    }
    for (const [versiculo, estado] of FALAS) {
      await cliente.query(
        `insert into acervo.mapa_fala (versiculo_id, estado) values ($1, $2) on conflict (versiculo_id) do nothing`,
        [versiculo, estado],
      );
    }
    for (const versiculo of AUSENTE_DO_GREGO) {
      await cliente.query(
        `insert into acervo.mapa_grego_ausente (versiculo_id) values ($1) on conflict do nothing`,
        [versiculo],
      );
    }

    // Seções de Robertson: a da multiplicação traz os quatro evangelhos como paralelas; a da tempestade, os três sinóticos.
    const { cincoMil, tempestade } = ELEMENTOS.secoes;
    await cliente.query(
      `insert into acervo.mapa_pericope (id, ordem, titulo_en, titulo_pt) values
         ($1, 90001, $2, $3), ($4, 90002, $5, $6)
       on conflict (id) do nothing`,
      [
        cincoMil.id,
        cincoMil.tituloEn,
        cincoMil.tituloPt,
        tempestade.id,
        tempestade.tituloEn,
        tempestade.tituloPt,
      ],
    );
    const trechos: ReadonlyArray<readonly [string, number, number, number]> = [
      [cincoMil.id, MT, chave(MT, 14, 13), chave(MT, 14, 21)],
      [cincoMil.id, MC, chave(MC, 6, 30), chave(MC, 6, 44)],
      [cincoMil.id, LC, chave(LC, 9, 10), chave(LC, 9, 17)],
      [cincoMil.id, JO, chave(JO, 6, 1), chave(JO, 6, 13)],
      [tempestade.id, MT, chave(MT, 8, 23), chave(MT, 8, 27)],
      [tempestade.id, MC, chave(MC, 4, 35), chave(MC, 4, 41)],
      [tempestade.id, LC, chave(LC, 8, 22), chave(LC, 8, 25)],
    ];
    for (const [pericope, evangelho, inicio, fim] of trechos) {
      await cliente.query(
        `insert into acervo.mapa_pericope_trecho (pericope_id, evangelho, inicio, fim) values ($1, $2, $3, $4)
         on conflict do nothing`,
        [pericope, evangelho, inicio, fim],
      );
    }

    // Evento, nós.
    await cliente.query(
      `insert into acervo.mapa_evento (id, titulo_en, titulo_pt, ordem) values ($1, $2, $3, 90001)
       on conflict (id) do nothing`,
      [ELEMENTOS.evento.id, "Feeding of the multitude (test event)", ELEMENTOS.evento.tituloPt],
    );
    for (const versiculo of VERSICULOS_DO_EVENTO) {
      await cliente.query(
        `insert into acervo.mapa_evento_versiculo (evento_id, versiculo_id) values ($1, $2) on conflict do nothing`,
        [ELEMENTOS.evento.id, versiculo],
      );
    }
    const pessoas: ReadonlyArray<readonly [string, string, string, boolean]> = [
      [ELEMENTOS.pessoas.jesus.id, "Jesus", "Jesus", true],
      [ELEMENTOS.pessoas.andre.id, "Andrew", "André", true],
      [
        CENARIOS.noCom45Ligacoes.id,
        "Person with 45 links (test)",
        CENARIOS.noCom45Ligacoes.nome,
        false,
      ],
    ];
    for (const [id, nomeEn, nomePt, consagrada] of pessoas) {
      await cliente.query(
        `insert into acervo.mapa_pessoa (id, nome_en, nome_pt, tem_forma_consagrada) values ($1, $2, $3, $4)
         on conflict (id) do nothing`,
        [id, nomeEn, nomePt, consagrada],
      );
    }
    await cliente.query(
      `insert into acervo.mapa_lugar (id, nome_en, nome_pt, tem_forma_consagrada) values ($1, 'Bethsaida', $2, true)
       on conflict (id) do nothing`,
      [ELEMENTOS.lugares.betsaida.id, ELEMENTOS.lugares.betsaida.nome],
    );
    await cliente.query(
      `insert into acervo.mapa_tema (id, nome_pt, descricao_pt, grupo, ordem) values
         ($1, $2, 'Tema de teste, visível.', 'teste', 90001),
         ($3, $4, 'Tema de teste, escondido: só tem Ligação com exibir falso.', 'teste', 90002),
         ($5, $6, 'Tema de teste, visível.', 'teste', 90003),
         ($7, $8, 'Tema de teste dos specs da fila do Admin.', 'teste', 90004)
       on conflict (id) do nothing`,
      [
        ELEMENTOS.temas.providencia.id,
        ELEMENTOS.temas.providencia.nome,
        CENARIOS.temaEscondido.id,
        CENARIOS.temaEscondido.nome,
        ELEMENTOS.temas.confianca.id,
        ELEMENTOS.temas.confianca.nome,
        ELEMENTOS.temas.fila.id,
        ELEMENTOS.temas.fila.nome,
      ],
    );

    // As Ligações.
    for (const l of ligacoesDaSemente()) {
      const b = l.b;
      await cliente.query(SQL_LIGACAO, [
        l.tipo,
        l.a[0],
        l.a[1],
        b.tipo,
        b.tipo === "passagem" ? null : b.id,
        b.tipo === "passagem" ? b.inicio : null,
        b.tipo === "passagem" ? b.fim : null,
        l.origem,
        l.metodo,
        "teste",
        l.votos ?? null,
        l.evento ?? null,
        l.estado ?? "nao_revisada",
        l.valorAnterior === undefined ? null : JSON.stringify(l.valorAnterior),
        l.exibir ?? true,
        l.chave,
      ]);
    }

    await cliente.query("commit");
  } catch (erro) {
    await cliente.query("rollback").catch(() => {});
    throw erro;
  }
}
