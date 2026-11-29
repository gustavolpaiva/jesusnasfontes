import {
  boolean,
  integer,
  numeric,
  primaryKey,
  smallint,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { acervo, versiculo } from "./texto";

// Declarações para o construtor de consultas. A fonte da verdade é db/migrations/0039_acervo_mapa_nos.sql (D-33: os nós do Mapa moram
// em `acervo`, sem esquema novo). Nenhuma coluna guarda data, ano, duração nem ordem cronológica (MAPA-11): `ordem` é a do texto.
// O jnf_app NÃO lê `mapa_lugar.latitude` nem `longitude` (D-08) e não lê `mapa_carga_registro`; o jnf_assistente não lê nada daqui (D-35).
// Uma consulta do aplicativo ao Lugar escolhe as colunas liberadas, nunca a tabela inteira.

export const mapaPessoa = acervo.table("mapa_pessoa", {
  id: text("id").primaryKey(),
  nomeEn: text("nome_en").notNull(),
  nomePt: text("nome_pt"),
  temFormaConsagrada: boolean("tem_forma_consagrada").notNull().default(false),
  genero: text("genero"),
});

export const mapaLugar = acervo.table("mapa_lugar", {
  id: text("id").primaryKey(),
  nomeEn: text("nome_en").notNull(),
  nomePt: text("nome_pt"),
  temFormaConsagrada: boolean("tem_forma_consagrada").notNull().default(false),
  // Guardadas para a carga e para a Fase 4; fora do `select` do aplicativo.
  latitude: numeric("latitude"),
  longitude: numeric("longitude"),
});

export const mapaEvento = acervo.table("mapa_evento", {
  id: text("id").primaryKey(),
  tituloEn: text("titulo_en").notNull(),
  tituloPt: text("titulo_pt"),
  ordem: integer("ordem").notNull(),
});

export const mapaEventoVersiculo = acervo.table(
  "mapa_evento_versiculo",
  {
    eventoId: text("evento_id")
      .notNull()
      .references(() => mapaEvento.id, { onDelete: "cascade" }),
    versiculoId: integer("versiculo_id")
      .notNull()
      .references(() => versiculo.id),
  },
  (tabela) => [primaryKey({ columns: [tabela.eventoId, tabela.versiculoId] })],
);

export const mapaTema = acervo.table("mapa_tema", {
  id: text("id").primaryKey(),
  nomePt: text("nome_pt").notNull(),
  descricaoPt: text("descricao_pt"),
  grupo: text("grupo"),
  ordem: integer("ordem").notNull(),
});

export const mapaPericope = acervo.table("mapa_pericope", {
  id: text("id").primaryKey(),
  ordem: integer("ordem").notNull().unique(),
  tituloEn: text("titulo_en").notNull(),
  tituloPt: text("titulo_pt"),
});

export const mapaPericopeTrecho = acervo.table(
  "mapa_pericope_trecho",
  {
    pericopeId: text("pericope_id")
      .notNull()
      .references(() => mapaPericope.id, { onDelete: "cascade" }),
    evangelho: smallint("evangelho").notNull(),
    inicio: integer("inicio").notNull(),
    fim: integer("fim").notNull(),
  },
  (tabela) => [primaryKey({ columns: [tabela.pericopeId, tabela.inicio] })],
);

/** Só a carga lê e escreve (T-03-05). */
export const mapaCargaRegistro = acervo.table("mapa_carga_registro", {
  conjunto: text("conjunto").primaryKey(),
  geracao: integer("geracao").notNull(),
  sha256Lock: text("sha256_lock").notNull(),
  carregadoEm: timestamp("carregado_em", { withTimezone: true }).notNull().defaultNow(),
});
