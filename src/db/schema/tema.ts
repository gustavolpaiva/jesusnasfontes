import {
  date,
  index,
  integer,
  jsonb,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { fichaItem } from "./acervo-ficha";
import { conteudo, estudo } from "./conteudo";
import { fonteParagrafo, versiculo } from "./texto";

// Declarações para o construtor de consultas. A fonte da verdade é db/migrations/0067_conteudo_tema.sql (restrições, privilégios e
// autoverificação moram lá). O aplicativo só lê estas tabelas; quem escreve é a carga.

/** A página pública do Tema. O id é o mesmo do Mapa, sem chave estrangeira para ele. */
export const tema = conteudo.table("tema", {
  id: text("id").primaryKey(),
  nome: text("nome").notNull(),
  resumo: text("resumo").notNull(),
  revisao: integer("revisao").notNull(),
  atualizadoEm: timestamp("atualizado_em", { withTimezone: true }).notNull().defaultNow(),
});

/** Os Estudos do Tema, em ordem. */
export const temaEstudo = conteudo.table(
  "tema_estudo",
  {
    temaId: text("tema_id")
      .notNull()
      .references(() => tema.id, { onDelete: "cascade" }),
    ordem: smallint("ordem").notNull(),
    estudoId: uuid("estudo_id")
      .notNull()
      .references(() => estudo.id, { onDelete: "restrict" }),
  },
  (t) => [primaryKey({ columns: [t.temaId, t.ordem] }), unique().on(t.temaId, t.estudoId)],
);

/** O glossário do Tema. */
export const temaTermo = conteudo.table(
  "tema_termo",
  {
    temaId: text("tema_id")
      .notNull()
      .references(() => tema.id, { onDelete: "cascade" }),
    ordem: smallint("ordem").notNull(),
    termo: text("termo").notNull(),
    definicao: text("definicao").notNull(),
  },
  (t) => [primaryKey({ columns: [t.temaId, t.ordem] })],
);

/** Nota de palavra ou de variante de manuscrito, presa a um intervalo de versículos. */
export const nota = conteudo.table(
  "nota",
  {
    id: text("id").primaryKey(),
    temaId: text("tema_id")
      .notNull()
      .references(() => tema.id, { onDelete: "cascade" }),
    tipo: text("tipo").notNull(),
    versiculoInicio: integer("versiculo_inicio")
      .notNull()
      .references(() => versiculo.id),
    versiculoFim: integer("versiculo_fim")
      .notNull()
      .references(() => versiculo.id),
    ordem: smallint("ordem").notNull(),
    titulo: text("titulo").notNull(),
    resumo: text("resumo").notNull(),
    texto: text("texto").notNull(),
    termo: text("termo"),
    transliteracao: text("transliteracao"),
    ecoLingua: text("eco_lingua"),
    ecoTransliteracao: text("eco_transliteracao"),
    ecoGlosa: text("eco_glosa"),
    testemunhos: jsonb("testemunhos").notNull().default([]),
    grau: text("grau").notNull(),
    propostaFornecedor: text("proposta_fornecedor").notNull(),
    propostaModelo: text("proposta_modelo").notNull(),
    conferidaFornecedor: text("conferida_fornecedor").notNull(),
    conferidaModelo: text("conferida_modelo").notNull(),
    conferidaEm: date("conferida_em").notNull(),
    conteudoHash: text("conteudo_hash").notNull(),
  },
  (t) => [
    unique("nota_ordem_unica").on(t.temaId, t.ordem),
    index("nota_por_versiculo").on(t.versiculoInicio, t.versiculoFim),
  ],
);

/** A Citação da nota: exatamente um alvo por linha (item de ficha, parágrafo de Fonte ou Passagem). */
export const notaCitacao = conteudo.table(
  "nota_citacao",
  {
    notaId: text("nota_id")
      .notNull()
      .references(() => nota.id, { onDelete: "cascade" }),
    ordem: smallint("ordem").notNull(),
    fichaItemId: text("ficha_item_id").references(() => fichaItem.id, { onDelete: "cascade" }),
    fonteParagrafoId: text("fonte_paragrafo_id").references(() => fonteParagrafo.id, {
      onDelete: "cascade",
    }),
    versiculoInicio: integer("versiculo_inicio").references(() => versiculo.id),
    versiculoFim: integer("versiculo_fim").references(() => versiculo.id),
    textoId: text("texto_id"),
    trecho: text("trecho"),
    idioma: text("idioma"),
  },
  (t) => [primaryKey({ columns: [t.notaId, t.ordem] })],
);
