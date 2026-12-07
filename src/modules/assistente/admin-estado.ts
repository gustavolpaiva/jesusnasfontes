import { sql } from "drizzle-orm";
import { comAcervo } from "@/db/com-acervo";
import { registrarErro } from "@/lib/registro";
import {
  type Configuracao,
  lerConfiguracao,
  lerProvedor,
  lerUsoDaJanela,
  type Provedor,
} from "./livro-de-cota";
import { lerMotores } from "./motores";
import { montarPortasDoApp } from "./motores-do-app";
import { versaoDeInstrucoesDoApp } from "./perguntar-do-app";
import { CONSENTIMENTO_CONFIRMADO_PELO_DONO } from "./texto-de-consentimento";
import { TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO } from "./texto-de-crise";

// O estado que o painel do Admin mostra (plano 04-31a; ASST-10; AD-01, AD-02; ROADMAP, critério 4): se o Assistente está ligado, o que já
// se gastou no dia e no mês, a cota por Estudante e a lista de PENDÊNCIAS para ligar. Só LEITURA: ligar e desligar são do plano 04-31b, e a
// recusa de ligar sem aprovação mora no banco (0050), não aqui. Esta lista é o que o painel MOSTRA ao Admin; ela nunca é a barreira.
//
// FECHADO POR PADRÃO: tudo o que não se consegue ler vira pendência, nunca "ok". Só `podeLigar === true` quando NENHUMA pendência existe.
// O que não pode ser lido de jeito nenhum (a configuração, o uso) LANÇA `ErroDoEstadoDoPainel` de texto fixo (INDETERMINADO), em vez de
// devolver um zero que pareceria verdadeiro.
//
// Segredo: o token do provedor é conferido pela EXISTÊNCIA da variável, pelo NOME; o valor nunca é guardado nem devolvido, e nenhum erro o
// carrega. Nenhum texto de pergunta passa por aqui; a falha registra só o contexto fixo e a classe (`registrarErro`).
//
// Só SERVIDOR: importa o livro de cota (que abre o papel do banco) e a composição dos motores. Nenhum componente "use client" pode importá-lo.

/** A variável do token do provedor da Fase 4 (D-37): a mesma que `motores-do-app.ts` aceita; um teste as prende. Só a EXISTÊNCIA é conferida. */
export const NOME_DA_VARIAVEL_DO_TOKEN = "CLOUDFLARE_API_TOKEN";

/** Os códigos fixos das pendências, na ordem em que o painel as lista. */
export const CODIGOS_DE_PENDENCIA = [
  "sem-token",
  "sem-motor",
  "provedor-fechado",
  "sem-cota",
  "sem-credito-mensal",
  "crise-provisoria",
  "consentimento-provisorio",
  "sem-aprovacao",
] as const;
export type CodigoDePendencia = (typeof CODIGOS_DE_PENDENCIA)[number];

export type EstadoDoPainel = {
  ligado: boolean;
  /** Unidades (neurons) gastas hoje (janela do dia, UTC) no provedor do primeiro motor; `null` quando não há motor configurado. */
  neuronsDoDia: number | null;
  /** O mesmo no mês corrente (UTC). */
  neuronsDoMes: number | null;
  /** A cota diária de perguntas por Estudante. */
  cotaPorEstudante: number;
  pendencias: CodigoDePendencia[];
  /** Verdadeiro só sem nenhuma pendência. */
  podeLigar: boolean;
};

/** Erro do estado do painel: texto fixo, sem `cause`, sem valor de configuração. */
export class ErroDoEstadoDoPainel extends Error {
  constructor() {
    super("estado do painel do assistente: leitura indisponivel");
    this.name = "ErroDoEstadoDoPainel";
  }
}

/** O que a composição do ambiente diz do motor: só ids e modelo, nunca a chave. */
export type ComposicaoLida = {
  /** Os ids dos motores, na ordem da configuração. */
  motores: readonly string[];
  /** O motor e o modelo PRIMEIROS (os do atestado). */
  motor: string;
  modelo: string;
  /** A versão de instruções (64 hexadecimais) do app. */
  versao: string;
  /** Os NOMES das variáveis de ambiente que o motor resolve em produção além do token (os marcadores `{NOME}` do baseUrl). Nunca valores. */
  variaveis: readonly string[];
};

export type DependenciasDoEstado = {
  lerConfiguracao: () => Promise<Configuracao>;
  lerProvedor: (id: string) => Promise<Provedor | null>;
  lerUsoDaJanela: (pedido: {
    provedor: string;
    dimensao: "unidades";
    janela: "dia" | "mes";
  }) => Promise<number>;
  /** `null` = sem motor (composição vazia). Lança se a configuração está quebrada (vira `sem-motor` e `sem-aprovacao`). */
  lerComposicao: () => ComposicaoLida | null;
  /** A existência do atestado do gabarito para o triplete (`acervo.assistente_aprovacao_existe`). */
  aprovacaoExiste: (motor: string, modelo: string, versao: string) => Promise<boolean>;
  /** O ambiente: só para conferir a EXISTÊNCIA do token pelo nome. */
  ambiente: Readonly<Record<string, string | undefined>>;
  crise: { confirmadoPeloDono: boolean };
  consentimento: { confirmadoPeloDono: boolean };
  registrar: (contexto: string, erro: unknown) => void;
};

const inteiroPositivo = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** O provedor serve? Ativo e com TODOS os limites positivos (limite nulo vira 0 no livro e fecha). */
function provedorAberto(p: Provedor | null): boolean {
  return (
    p !== null &&
    p.ativo === true &&
    inteiroPositivo(p.limiteRpm) &&
    inteiroPositivo(p.limiteRpd) &&
    inteiroPositivo(p.limiteUnidadesDia) &&
    inteiroPositivo(p.limiteConcorrencia)
  );
}

export function fabricarEstadoDoPainel(deps: DependenciasDoEstado): () => Promise<EstadoDoPainel> {
  const avisar = (contexto: string, erro: unknown): void => {
    try {
      deps.registrar(contexto, erro);
    } catch {
      // o registro nunca derruba a leitura
    }
  };

  return async function estadoDoPainel(): Promise<EstadoDoPainel> {
    const pendentes = new Set<CodigoDePendencia>();

    // A configuração é o que o painel mais precisa: sem ela não há "ligado" para mostrar (INDETERMINADO, nunca desligado).
    let configuracao: Configuracao;
    try {
      configuracao = await deps.lerConfiguracao();
    } catch (erro) {
      avisar("assistente-admin-estado-configuracao", erro);
      throw new ErroDoEstadoDoPainel();
    }

    // O motor e a versão: a mesma composição que o orquestrador usa. Configuração quebrada = sem motor (fechado).
    let composicao: ComposicaoLida | null = null;
    try {
      composicao = deps.lerComposicao();
    } catch (erro) {
      avisar("assistente-admin-estado-composicao", erro);
    }

    // Token e conta: só a existência, pelo nome (o token e todo marcador `{NOME}` do baseUrl dos motores). O valor não é guardado em
    // variável nenhuma deste módulo; o que o motor não consegue resolver em produção é pendência, nunca "pronto".
    const exigidas = new Set<string>([NOME_DA_VARIAVEL_DO_TOKEN, ...(composicao?.variaveis ?? [])]);
    for (const nome of exigidas) {
      const valor = deps.ambiente[nome];
      if (typeof valor !== "string" || valor.trim() === "") pendentes.add("sem-token");
    }
    if (composicao === null || composicao.motores.length === 0) {
      pendentes.add("sem-motor");
      // Sem motor não há provedor a abrir nem triplete a aprovar: as duas pendências valem juntas (fechado).
      pendentes.add("provedor-fechado");
      pendentes.add("sem-aprovacao");
      composicao = null;
    }

    let neuronsDoDia: number | null = null;
    let neuronsDoMes: number | null = null;
    if (composicao !== null) {
      // Todo motor da cadeia precisa estar aberto: o roteador pode cair em qualquer um.
      for (const id of composicao.motores) {
        let aberto = false;
        try {
          aberto = provedorAberto(await deps.lerProvedor(id));
        } catch (erro) {
          avisar("assistente-admin-estado-provedor", erro);
        }
        if (!aberto) pendentes.add("provedor-fechado");
      }

      // O uso é só mostrado (os neurons do dia e do mês do primeiro motor); leitura que falha é INDETERMINADO, nunca zero.
      try {
        neuronsDoDia = await deps.lerUsoDaJanela({
          provedor: composicao.motor,
          dimensao: "unidades",
          janela: "dia",
        });
        neuronsDoMes = await deps.lerUsoDaJanela({
          provedor: composicao.motor,
          dimensao: "unidades",
          janela: "mes",
        });
      } catch (erro) {
        avisar("assistente-admin-estado-uso", erro);
        throw new ErroDoEstadoDoPainel();
      }

      // O atestado do gabarito para o triplete do servidor; leitura que falha = sem aprovação (fechado).
      let aprovada = false;
      try {
        aprovada =
          (await deps.aprovacaoExiste(composicao.motor, composicao.modelo, composicao.versao)) ===
          true;
      } catch (erro) {
        avisar("assistente-admin-estado-aprovacao", erro);
      }
      if (!aprovada) pendentes.add("sem-aprovacao");
    }

    if (!inteiroPositivo(configuracao.cotaDiariaEstudante)) pendentes.add("sem-cota");
    if (!inteiroPositivo(configuracao.creditoMensalUnidades)) pendentes.add("sem-credito-mensal");
    if (deps.crise.confirmadoPeloDono !== true) pendentes.add("crise-provisoria");
    if (deps.consentimento.confirmadoPeloDono !== true) pendentes.add("consentimento-provisorio");

    const pendencias = CODIGOS_DE_PENDENCIA.filter((c) => pendentes.has(c));
    return {
      ligado: configuracao.ligado === true,
      neuronsDoDia,
      neuronsDoMes,
      cotaPorEstudante: configuracao.cotaDiariaEstudante,
      pendencias,
      podeLigar: pendencias.length === 0,
    };
  };
}

/** A composição real: os ids e o modelo dos motores e a versão de instruções, ambos da MESMA leitura do ambiente. */
export function lerComposicaoDoApp(): ComposicaoLida | null {
  const { motores, modelos, descricao } = montarPortasDoApp(process.env);
  if (descricao === undefined || motores.length === 0) return null;
  // A mesma leitura validada de `montarPortasDoApp` (a flag de loopback é a dela): daqui só saem os NOMES dos marcadores `{NOME}`.
  const aceitarLoopbackHttp = process.env.JNF_E2E === "1" && process.env.VERCEL_ENV === undefined;
  const variaveis = lerMotores(process.env, { aceitarLoopbackHttp }).flatMap((c) =>
    [...c.baseUrl.matchAll(/\{([A-Z][A-Z0-9_]*)\}/g)].map((m) => m[1] as string),
  );
  return {
    motores,
    motor: descricao.motor,
    modelo: modelos[descricao.motor] ?? descricao.modelo,
    versao: versaoDeInstrucoesDoApp(process.env),
    variaveis,
  };
}

/** `acervo.assistente_aprovacao_existe`: o `jnf_app` não lê a tabela; a função devolve só verdadeiro ou falso. */
async function aprovacaoExisteNoBanco(
  motor: string,
  modelo: string,
  versao: string,
): Promise<boolean> {
  return comAcervo(async (tx) => {
    const r = await tx.execute<{ existe: boolean }>(
      sql`select acervo.assistente_aprovacao_existe(${motor}::text, ${modelo}::text, ${versao}::text) as existe`,
    );
    return r.rows[0]?.existe === true;
  });
}

export const estadoDoPainel = fabricarEstadoDoPainel({
  lerConfiguracao,
  lerProvedor,
  lerUsoDaJanela,
  lerComposicao: lerComposicaoDoApp,
  aprovacaoExiste: aprovacaoExisteNoBanco,
  ambiente: process.env,
  crise: { confirmadoPeloDono: TEXTO_DE_CRISE_CONFIRMADO_PELO_DONO },
  consentimento: { confirmadoPeloDono: CONSENTIMENTO_CONFIRMADO_PELO_DONO },
  registrar: registrarErro,
});
