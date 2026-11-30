import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  integer,
  primaryKey,
  smallint,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { acervo } from "./texto";

// Declarações para o construtor de consultas. A fonte da verdade é db/migrations/0044_acervo_assistente_cota.sql (D-33: sem esquema novo, tabelas
// em `acervo` com o prefixo `assistente_`). Só o jnf_assistente lê e escreve (sem `delete`); o jnf_app e o jnf_carga não têm privilégio algum
// nestas tabelas, e o jnf_assistente só LÊ a configuração e o provedor. O interruptor muda pelas funções `acervo.assistente_definir_interruptor`
// (Admin com segundo fator, só o jnf_app) e `acervo.assistente_desligar` (só desliga, só o jnf_carga). Nenhum texto de pergunta mora aqui (D-26).
// Nada disto é lido pelo aplicativo nesta fase: a declaração existe para a Fase 4 e para os testes.

export const ESTADOS_DO_DISJUNTOR = ["fechado", "aberto", "meio_aberto"] as const;
export const DIMENSOES_DO_USO = ["pedidos", "unidades"] as const;
export const JANELAS_DO_USO = ["minuto", "dia", "mes"] as const;

/** Uma linha só: o interruptor (nasce desligado), a cota diária por Estudante (nasce 0) e o crédito mensal em unidades (nasce 0). */
export const assistenteConfiguracao = acervo.table(
  "assistente_configuracao",
  {
    id: boolean("id").primaryKey().notNull().default(true),
    ligado: boolean("ligado").notNull().default(false),
    cotaDiariaEstudante: integer("cota_diaria_estudante").notNull().default(0),
    creditoMensalUnidades: bigint("credito_mensal_unidades", { mode: "number" })
      .notNull()
      .default(0),
  },
  (t) => [
    check("assistente_configuracao_uma_linha", sql`${t.id}`),
    check("assistente_configuracao_cota_valida", sql`${t.cotaDiariaEstudante} >= 0`),
    check("assistente_configuracao_credito_valido", sql`${t.creditoMensalUnidades} >= 0`),
  ],
);

/** O que se sabe do provedor. Limite nulo é desconhecido e vale 0: nada passa. */
export const assistenteProvedor = acervo.table("assistente_provedor", {
  id: text("id").primaryKey(),
  ativo: boolean("ativo").notNull().default(false),
  limiteRpm: integer("limite_rpm"),
  limiteRpd: integer("limite_rpd"),
  limiteUnidadesDia: bigint("limite_unidades_dia", { mode: "number" }),
  limiteConcorrencia: integer("limite_concorrencia").notNull().default(3),
});

/** O disjuntor do provedor. */
export const assistenteProvedorEstado = acervo.table(
  "assistente_provedor_estado",
  {
    provedor: text("provedor").primaryKey(),
    estado: text("estado", { enum: ESTADOS_DO_DISJUNTOR }).notNull().default("fechado"),
    falhasSeguidas: integer("falhas_seguidas").notNull().default(0),
    abertoAte: timestamp("aberto_ate", { withTimezone: true }),
    reaberturas: integer("reaberturas").notNull().default(0),
    motivo: text("motivo"),
  },
  (t) => [
    foreignKey({
      name: "assistente_provedor_estado_provedor_fk",
      columns: [t.provedor],
      foreignColumns: [assistenteProvedor.id],
    }),
  ],
);

/** O livro de uso por provedor, dimensão (pedidos ou unidades) e janela. */
export const assistenteUsoJanela = acervo.table(
  "assistente_uso_janela",
  {
    provedor: text("provedor").notNull(),
    dimensao: text("dimensao", { enum: DIMENSOES_DO_USO }).notNull(),
    janela: text("janela", { enum: JANELAS_DO_USO }).notNull(),
    inicio: timestamp("inicio", { withTimezone: true }).notNull(),
    usado: bigint("usado", { mode: "number" }).notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.provedor, t.dimensao, t.janela, t.inicio] }),
    foreignKey({
      name: "assistente_uso_janela_provedor_fk",
      columns: [t.provedor],
      foreignColumns: [assistenteProvedor.id],
    }),
  ],
);

/** O uso de cada Estudante no dia. Sem chave estrangeira para `auth`: a retenção da Fase 4 apaga por conta. */
export const assistenteUsoEstudanteDia = acervo.table(
  "assistente_uso_estudante_dia",
  {
    estudanteId: uuid("estudante_id").notNull(),
    dia: date("dia").notNull(),
    usado: integer("usado").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.estudanteId, t.dia] })],
);

/** A trava de concorrência: n vagas por provedor, cada uma ocupada até um instante. */
export const assistenteSlot = acervo.table(
  "assistente_slot",
  {
    provedor: text("provedor").notNull(),
    n: smallint("n").notNull(),
    ocupadoAte: timestamp("ocupado_ate", { withTimezone: true }),
    por: uuid("por"),
  },
  (t) => [
    primaryKey({ columns: [t.provedor, t.n] }),
    foreignKey({
      name: "assistente_slot_provedor_fk",
      columns: [t.provedor],
      foreignColumns: [assistenteProvedor.id],
    }),
  ],
);

/** O registro de excedente: o pedido recusado, o provedor, o motivo e quando. Nunca o texto da pergunta. */
export const assistenteRecusa = acervo.table(
  "assistente_recusa",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provedor: text("provedor").notNull(),
    motivo: text("motivo").notNull(),
    em: timestamp("em", { withTimezone: true }).notNull().defaultNow(),
    estudanteId: uuid("estudante_id"),
  },
  (t) => [
    foreignKey({
      name: "assistente_recusa_provedor_fk",
      columns: [t.provedor],
      foreignColumns: [assistenteProvedor.id],
    }),
  ],
);
