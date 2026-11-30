import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { mapaEvento } from "./mapa-nos";
import { acervo } from "./texto";

// Declarações para o construtor de consultas. A fonte da verdade é db/migrations/0042_acervo_mapa_ligacao.sql (D-33: a Ligação mora em
// `acervo`, sem esquema novo). O jnf_app só LÊ esta tabela, filtrada por política de linha (o Estudante vê `exibir` e não removida; o
// Admin com segundo fator vê tudo); o estado de revisão só muda pela função do plano 03-06. O jnf_assistente não lê nada daqui (D-35).
// Nenhuma coluna guarda quem revisou (D-04) nem data de negócio (MAPA-11).

export const ORIGENS_DA_LIGACAO = ["extraida", "inferida"] as const;
export const ESTADOS_DE_REVISAO = ["nao_revisada", "confirmada", "corrigida", "removida"] as const;
export const TIPOS_DE_LIGACAO = [
  "paralela",
  "referencia_cruzada",
  "pessoa",
  "lugar",
  "tema",
] as const;
export const TIPOS_DA_PONTA_B = ["passagem", "pessoa", "lugar", "tema", "pericope"] as const;

/** A Ligação entre a Passagem de partida (A) e outra Passagem ou um nó (B), com origem e estado de revisão. */
export const mapaLigacao = acervo.table(
  "mapa_ligacao",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tipo: text("tipo", { enum: TIPOS_DE_LIGACAO }).notNull(),
    aInicio: integer("a_inicio").notNull(),
    aFim: integer("a_fim").notNull(),
    bTipo: text("b_tipo", { enum: TIPOS_DA_PONTA_B }).notNull(),
    bId: text("b_id"),
    bInicio: integer("b_inicio"),
    bFim: integer("b_fim"),
    origem: text("origem", { enum: ORIGENS_DA_LIGACAO }).notNull(),
    conjuntoOuMetodo: text("conjunto_ou_metodo").notNull(),
    versaoDoDado: text("versao_do_dado").notNull(),
    votos: integer("votos"),
    eventoId: text("evento_id").references(() => mapaEvento.id),
    estadoRevisao: text("estado_revisao", { enum: ESTADOS_DE_REVISAO })
      .notNull()
      .default("nao_revisada"),
    revisadoEm: timestamp("revisado_em", { withTimezone: true }),
    valorAnterior: jsonb("valor_anterior"),
    exibir: boolean("exibir").notNull(),
    chaveNatural: text("chave_natural").notNull(),
    criadoEm: timestamp("criado_em", { withTimezone: true }).notNull().defaultNow(),
    // Gerada pelo banco: SHA-256 hexadecimal do conteúdo que o Admin viu (nunca enviada por quem escreve).
    conteudoHash: text("conteudo_hash").generatedAlwaysAs(
      sql`acervo.mapa_ligacao_hash(tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo, estado_revisao, exibir)`,
    ),
  },
  (tabela) => [
    unique("mapa_ligacao_chave_natural_unica").on(tabela.chaveNatural),
    index("mapa_ligacao_por_a").on(tabela.aInicio, tabela.aFim),
    index("mapa_ligacao_por_b").on(tabela.bTipo, tabela.bId),
    index("mapa_ligacao_por_estado").on(tabela.tipo, tabela.estadoRevisao, tabela.exibir),
  ],
);

/**
 * A ligação Fonte-Passagem: VISÃO `security_invoker` sobre as Citações, nunca uma cópia. Só aparece a Citação aprovada por Admin
 * (`aprovada`) ou publicada como revisada por IA (`revisada_por_ia`). Só o jnf_app lê.
 */
export const SITUACOES_DA_LIGACAO_DE_FONTE = ["aprovada", "revisada_por_ia"] as const;
export const mapaLigacaoFonte = acervo
  .view("mapa_ligacao_fonte", {
    citacaoId: uuid("citacao_id").notNull(),
    afirmacaoId: text("afirmacao_id").notNull(),
    estudoId: uuid("estudo_id"),
    fonteId: uuid("fonte_id").notNull(),
    fonteSlug: text("fonte_slug").notNull(),
    fonteTitulo: text("fonte_titulo").notNull(),
    secaoId: text("secao_id"),
    secaoTitulo: text("secao_titulo"),
    passagemInicio: integer("passagem_inicio").notNull(),
    passagemFim: integer("passagem_fim").notNull(),
    situacao: text("situacao", { enum: SITUACOES_DA_LIGACAO_DE_FONTE }).notNull(),
  })
  .existing();
