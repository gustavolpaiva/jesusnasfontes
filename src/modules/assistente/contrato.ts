import { z } from "zod";
import { NIVEIS } from "@/modules/acervo/schemas";
import type { TipoDeTrecho, TrechoRecuperado } from "./recuperacao";

// Contrato de estados da resposta do Assistente (plano 04-05a, ASST-01, pesquisa Seção C): a única fonte dos NOMES
// de estado e dos campos de cada um, consumida pela tela, pelo histórico e pelo orquestrador (os planos 04-11 e
// 04-18a em diante importam daqui; nunca escrevem os nomes à mão). Os CINCO estados do roteador (`ESTADOS`, em
// roteador.ts) ficam como estão: este contrato é a união EXIBIDA ao Estudante e os mapeia, não os substitui.
//
// Só tipos e esquemas zod ESTRITOS (D-25, T-04-126): estado desconhecido, campo faltando ou campo extra reprova.
// O arquivo não lê entrada hostil, não decide nada de segurança e não importa roteador, adaptador, banco nem
// ambiente — o import de ./recuperacao é SÓ de tipo (apagado na compilação) e amarra a Citação ao banco. O canal de
// segurança da saída do modelo (URL, marcação, imperativo, invisíveis) é o analisador do plano 04-05b.
//
// A Citação exibida só tem campos que vêm do banco (TrechoRecuperado): nenhum campo aceita texto do modelo — nem
// título, nem URL, nem página (D-25). A crise não guarda texto, modo nem hora (AD-05): o estado leva só a classe,
// que escolhe o texto fixo provisório do dono (plano 04-09). Os horários de volta (voltaEm) são instantes ISO na
// forma canônica UTC (terminando em Z): o dia do Estudante vira à meia-noite de São Paulo (03:00Z) e o do provedor
// à meia-noite UTC (21:00 em Brasília); a tela formata em horário de Brasília.

export const ESTADOS_DO_ASSISTENTE = [
  "consentimento",
  "crise",
  "desligado",
  "cota_do_estudante",
  "ocupado",
  "indisponivel",
  "sem_fonte",
  "pessoal",
  "resposta",
] as const;

/** A união fechada dos estados exibidos; a ordem é a da pesquisa (Seção C). */
export type EstadoDoAssistente = (typeof ESTADOS_DO_ASSISTENTE)[number];

const CLASSES_DE_CRISE = ["vida", "abuso"] as const;
/** Classe da resposta fixa de crise (ASST-07): escolhe o texto do dono; a crise não guarda mais nada (AD-05). */
export type ClasseDeCrise = (typeof CLASSES_DE_CRISE)[number];

const MOTIVOS_DE_INDISPONIBILIDADE = ["motor", "cota_do_provedor", "credito_perto_do_fim"] as const;
/** Por que o Assistente parou de aceitar pergunta nova (AD-11: neurons do dia a 90% é "perto do fim"). */
export type MotivoDeIndisponibilidade = (typeof MOTIVOS_DE_INDISPONIBILIDADE)[number];

const TRADICOES = ["catolica", "ortodoxa", "protestante"] as const;
/** Tradição de uma Leitura de Divergência, como no banco (conteudo.divergencia_leitura, D-35). */
export type Tradicao = (typeof TRADICOES)[number];

/**
 * Citação exibida ao Estudante: os campos de `TrechoRecuperado` que a tela mostra, e SÓ eles. O `apoioPt` fica de
 * fora (é auxílio do validador, não se exibe) e nenhum campo vem do texto do modelo (D-25, T-04-126).
 */
export type CitacaoExibida = Pick<
  TrechoRecuperado,
  | "n"
  | "paragrafoId"
  | "fonteSlug"
  | "fonteTitulo"
  | "secaoId"
  | "idioma"
  | "nivel"
  | "tipo"
  | "rotuloDeFicha"
  | "texto"
>;

/** Afirmação validada que a tela exibe: texto em português e as Citações do banco que o validador aceitou. */
export type AfirmacaoExibida = {
  texto: string;
  citacoes: CitacaoExibida[];
};

/** Uma Leitura confessional autorada (do banco, plano 04-29); nunca gerada pelo modelo (D-35, ASST-06). */
export type LeituraDeDivergencia = {
  tradicao: Tradicao;
  resumo: string;
};

/** Divergência entre tradições do Estudo mais próximo da pergunta pessoal (ASST-06, plano 04-29). */
export type DivergenciaExibida = {
  estudoId: string;
  tema: string;
  leituras: LeituraDeDivergencia[];
};

/** Os braços da recuperação (o mesmo vocabulário de `recuperar-hibrida.ts`; aqui só o nome, sem importar o módulo do banco). */
export const BRACOS_DE_RECUPERACAO = ["lexical", "vetor", "grafo"] as const;
export type BracoDeRecuperacao = (typeof BRACOS_DE_RECUPERACAO)[number];

/**
 * Metadados do pedido: o motor que serviu (ou null quando nenhum foi chamado) e a versão de instruções, que a ação grava no
 * histórico; `bracosUsados` e `vetorIndisponivel` NUNCA vão ao Estudante nem ao histórico. `bracosUsados` são os braços que RESPONDERAM (vazio antes da recuperação e quando nenhum respondeu);
 * `vetorIndisponivel` é verdadeiro quando o vetor não respondeu (sem embeddings configurados, porta ou banco fora) e a recuperação
 * degradou para o lexical, declarado.
 */
export type MetaDoPedido = {
  motor: string | null;
  versaoInstrucoes: string;
  bracosUsados: BracoDeRecuperacao[];
  vetorIndisponivel: boolean;
};

/** A união discriminada por `estado` que a tela e o histórico consomem; os campos de cada um são os da pesquisa. */
export type RespostaDoAssistente =
  | { estado: "consentimento"; versao: string }
  | { estado: "crise"; classe: ClasseDeCrise }
  | { estado: "desligado" }
  | { estado: "cota_do_estudante"; usadas: number; limite: number; voltaEm: string }
  | { estado: "ocupado" }
  | { estado: "indisponivel"; motivo: MotivoDeIndisponibilidade; voltaEm: string | null }
  | { estado: "sem_fonte"; descartadas: number }
  | {
      estado: "pessoal";
      afirmacoes: AfirmacaoExibida[];
      descartadas: number;
      divergencias: DivergenciaExibida[];
      semLeituraConfessional: boolean;
    }
  | { estado: "resposta"; afirmacoes: AfirmacaoExibida[]; descartadas: number };

const TIPOS_DE_TRECHO = [
  "paragrafo",
  "ficha",
  "ficha-item",
] as const satisfies readonly TipoDeTrecho[];

const instanteIso = z.iso.datetime();
const contagem = z.number().int().min(0);

export const esquemaDaCitacao = z.strictObject({
  /** Marcador [n] do prompt: de 1 em diante, na ordem de relevância (vem do banco). */
  n: z.number().int().min(1),
  paragrafoId: z.string(),
  fonteSlug: z.string(),
  fonteTitulo: z.string(),
  secaoId: z.string().nullable(),
  idioma: z.string(),
  nivel: z.enum(NIVEIS),
  tipo: z.enum(TIPOS_DE_TRECHO),
  rotuloDeFicha: z.literal("verificada").nullable(),
  texto: z.string(),
});

export const esquemaDaAfirmacao = z.strictObject({
  texto: z.string(),
  citacoes: z.array(esquemaDaCitacao),
});

export const esquemaDaDivergencia = z.strictObject({
  estudoId: z.string(),
  tema: z.string(),
  leituras: z.array(z.strictObject({ tradicao: z.enum(TRADICOES), resumo: z.string() })),
});

export const esquemaDaMetaDoPedido = z.strictObject({
  motor: z.string().nullable(),
  versaoInstrucoes: z.string(),
  bracosUsados: z.array(z.enum(BRACOS_DE_RECUPERACAO)),
  vetorIndisponivel: z.boolean(),
});

/** O esquema estrito de cada variante: união discriminada por `estado`; desconhecido, faltando e extra reprova. */
export const esquemaDaResposta = z.discriminatedUnion("estado", [
  z.strictObject({ estado: z.literal("consentimento"), versao: z.string() }),
  z.strictObject({ estado: z.literal("crise"), classe: z.enum(CLASSES_DE_CRISE) }),
  z.strictObject({ estado: z.literal("desligado") }),
  z.strictObject({
    estado: z.literal("cota_do_estudante"),
    usadas: contagem,
    limite: contagem,
    voltaEm: instanteIso,
  }),
  z.strictObject({ estado: z.literal("ocupado") }),
  z.strictObject({
    estado: z.literal("indisponivel"),
    motivo: z.enum(MOTIVOS_DE_INDISPONIBILIDADE),
    voltaEm: instanteIso.nullable(),
  }),
  z.strictObject({ estado: z.literal("sem_fonte"), descartadas: contagem }),
  z.strictObject({
    estado: z.literal("pessoal"),
    afirmacoes: z.array(esquemaDaAfirmacao),
    descartadas: contagem,
    divergencias: z.array(esquemaDaDivergencia),
    semLeituraConfessional: z.boolean(),
  }),
  z.strictObject({
    estado: z.literal("resposta"),
    afirmacoes: z.array(esquemaDaAfirmacao),
    descartadas: contagem,
  }),
]);

/**
 * Só compila com `never`: o `default` de um switch exaustivo sobre `EstadoDoAssistente` entrega `never` e compila;
 * um estado esquecido deixa de ser `never` e o arquivo NÃO compila. Chamada com valor em tempo de execução (valor
 * fora do contrato que chegou de fora), lança — nunca devolve. Mensagem fixa, sem o valor.
 */
export function exaustivo(valor: never): never {
  void valor;
  throw new Error("valor fora da união de estados do assistente");
}
