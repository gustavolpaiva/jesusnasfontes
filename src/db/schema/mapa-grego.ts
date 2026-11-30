import { index, integer, numeric, primaryKey, text } from "drizzle-orm/pg-core";
import { acervo, versiculo } from "./texto";

// Declarações para o construtor de consultas. A fonte da verdade é db/migrations/0041_acervo_mapa_grego.sql (D-33: sem esquema novo).
// O grego fica nos bastidores (D-11): o lema grego é chave interna em NFC e o Estudante vê a transliteração e a glosa em português.
// O jnf_app só lê estas tabelas; o jnf_assistente não lê nada daqui (D-35); a carga escreve (DML, nunca TRUNCATE).

/** O lema grego (NFC, nunca exibido), a transliteração que o Estudante vê e a glosa em português do dicionário. */
export const mapaLema = acervo.table("mapa_lema", {
  id: text("id").primaryKey(),
  transliteracao: text("transliteracao").notNull(),
  glosaPt: text("glosa_pt"),
});

/** Que lema ocorre em que versículo do grego crítico. */
export const mapaVersiculoLema = acervo.table(
  "mapa_versiculo_lema",
  {
    versiculoId: integer("versiculo_id")
      .notNull()
      .references(() => versiculo.id),
    lemaId: text("lema_id")
      .notNull()
      .references(() => mapaLema.id),
  },
  (t) => [
    primaryKey({ columns: [t.versiculoId, t.lemaId] }),
    index("mapa_versiculo_lema_por_lema").on(t.lemaId),
  ],
);

/** A fala de Jesus por versículo (D-10): `jesus`, `parcial` (marcação aproximada) ou `nao`. */
export const mapaFala = acervo.table("mapa_fala", {
  versiculoId: integer("versiculo_id")
    .primaryKey()
    .references(() => versiculo.id),
  estado: text("estado").notNull(),
});

/** Família de lexemas (o que `to_tsvector('public.pt_unaccent', ...)` produz) → lemas candidatos, com a cobertura medida (0 a 1). */
export const mapaDicionario = acervo.table(
  "mapa_dicionario",
  {
    familiaId: text("familia_id").notNull(),
    lexema: text("lexema").notNull(),
    lemaId: text("lema_id")
      .notNull()
      .references(() => mapaLema.id),
    cobertura: numeric("cobertura").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.familiaId, t.lexema, t.lemaId] }),
    index("mapa_dicionario_por_lexema").on(t.lexema),
  ],
);

/** Versículo dos evangelhos que o grego crítico não traz (lista fechada). */
export const mapaGregoAusente = acervo.table("mapa_grego_ausente", {
  versiculoId: integer("versiculo_id")
    .primaryKey()
    .references(() => versiculo.id),
});
