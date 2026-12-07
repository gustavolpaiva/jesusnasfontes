import { detectarCrise } from "./crise";
import { estadoDoDisjuntor } from "./disjuntor";
import { lerDivergenciasDaPergunta } from "./divergencias";
import { expandirConsulta, type Glossario } from "./expansao";
import { gerarFronteira } from "./instrucoes";
import { LIMIAR_INICIAL } from "./limiar";
import { lerConfiguracao, lerProvedor, lerUsoDaJanela, lerUsoDoEstudante } from "./livro-de-cota";
import { montarPortasDoApp, type PortasDoApp } from "./motores-do-app";
import { estimarUnidades } from "./neurons";
import {
  type DependenciasDoOrquestrador,
  fabricarPerguntar,
  type LeituraDeUso,
  type SaidaDoOrquestrador,
} from "./orquestrador";
import { fabricarRecuperacaoDoApp, versaoDeInstrucoesDoApp } from "./perguntar-do-app";
import type { PortaDeEmbeddings } from "./porta-embeddings";
import { fabricarRecuperar } from "./recuperacao";
import { fabricarRecuperarVetor } from "./recuperar-hibrida";
import { responder as responderDoRoteador } from "./roteador";
import { criarVerificadorPorModelo } from "./verificador-semantico-modelo";

// Composição de MEDIÇÃO do Assistente (plano 04-36, ASST-13, D-29): o MESMO orquestrador da produção (crise, recuperação híbrida, roteador,
// analisador, validador com verificador), montado para o arnês de avaliação medir o que o Estudante usa. Difere da produção em três
// pontos, todos aqui e em nenhum outro arquivo:
//   1. a identidade é a de MEDIÇÃO (`ESTUDANTE_DE_MEDICAO`, fixa; o chamador não escolhe o Estudante), então nenhuma pergunta do gabarito
//      toca o histórico, o consentimento nem a cota de um Estudante real;
//   2. o consentimento é sempre vigente (a identidade de medição não é uma pessoa e não há quem aceite);
//   3. a unidade da cota diária do Estudante é dispensada em TODA chamada ao roteador (`semCotaDoEstudante`), inclusive a da recuperação
//      vetorial; o livro do PROVEDOR (limite, crédito, janela, disjuntor) segue valendo: a medição gasta crédito de verdade e respeita a parada.
// Mais: `registrarMedicao` liga a `meta.medicao` (ids e vereditos, nunca texto).
//
// NENHUMA ROTA IMPORTA ESTE ARQUIVO (T-04-103): só `scripts/assistente/motor-do-assistente.ts` (declarado em `tests/support/superficie/04-36.ts`)
// e testes. A dispensa de consentimento e de cota nunca é alcançável por uma Server Action, uma rota ou um componente; o teste de superfície
// prova que nenhum outro arquivo de `src` o importa, e a produção (`perguntar-do-app.ts`) nunca passa `registrarMedicao`.
//
// Erro de configuração nunca vira sucesso silencioso: sem motor (Assistente fechado) ou com configuração inválida este módulo LANÇA, em vez
// de devolver `desligado` como a produção faz. Privacidade: a pergunta nunca é argumento de registro nem de erro; nada aqui escreve em saída.

/** O Estudante de medição: identidade FIXA, sintética, que não é conta de ninguém. */
export const ESTUDANTE_DE_MEDICAO = "00000000-0000-4000-8000-0000000a11ee";

export type PedidoDeMedicao = { pergunta: string };

export type PerguntarDeMedicao = (pedido: PedidoDeMedicao) => Promise<SaidaDoOrquestrador>;

export type DependenciasDeMedicao = {
  /** Motores, portas e modelos (a produção usa `montarPortasDoApp`; os testes injetam o simulado). Sem motor: lança. */
  composicao: Pick<PortasDoApp, "motores" | "portas" | "modelos"> & {
    embeddings?: PortaDeEmbeddings | null;
  };
  /** A versão de instruções da configuração composta (a mesma que o atestado lê). */
  versaoInstrucoes: string;
  /** Glossário pt para en da expansão; o chamador o lê e o confere (sem leitura silenciosa que vira vazio). */
  glossario: Glossario;
  recuperarLexical: Parameters<typeof fabricarRecuperacaoDoApp>[0]["recuperarLexical"];
  recuperarVetor: Parameters<typeof fabricarRecuperacaoDoApp>[0]["recuperarVetor"];
  porta: Parameters<typeof fabricarRecuperacaoDoApp>[0]["porta"];
  responder: DependenciasDoOrquestrador["responder"];
  lerDivergencias: NonNullable<DependenciasDoOrquestrador["lerDivergencias"]>;
  leituraDeUso: LeituraDeUso;
  gerarFronteira?: () => string;
  agora?: () => Date;
};

/** A estimativa pelo maior preço entre os modelos dos motores (a lista não é vazia). */
function estimadorPeloMaiorPreco(
  modelos: readonly string[],
): DependenciasDoOrquestrador["estimar"] {
  return (entrada) => Math.max(...modelos.map((modelo) => estimarUnidades({ modelo, ...entrada })));
}

/** O orquestrador real em modo de medição. Lança (texto fixo) sem motor: nunca devolve um Assistente fechado em silêncio. */
export function fabricarPerguntarDeMedicao(deps: DependenciasDeMedicao): PerguntarDeMedicao {
  const { motores, portas, modelos, embeddings = null } = deps.composicao;
  if (motores.length === 0) throw new Error("medicao: sem motor configurado (Assistente fechado)");
  if (deps.versaoInstrucoes === "") throw new Error("medicao: sem versao de instrucoes");
  const estimar = estimadorPeloMaiorPreco(motores.map((id) => modelos[id] as string));
  // A dispensa da cota do Estudante vale para TODA saída ao roteador (chat, verificador e embeddings da recuperação): é o único ponto.
  const responder: DependenciasDoOrquestrador["responder"] = (pedido) =>
    deps.responder({ ...pedido, semCotaDoEstudante: true });
  const interno = fabricarPerguntar({
    detectarCrise,
    expandir: (consulta) => expandirConsulta(consulta, deps.glossario),
    recuperar: fabricarRecuperacaoDoApp({
      embeddings,
      recuperarLexical: deps.recuperarLexical,
      recuperarVetor: deps.recuperarVetor,
      porta: deps.porta,
      responder,
    }),
    responder,
    motores,
    portas,
    criarVerificador: (estudanteId) =>
      criarVerificadorPorModelo({ responder, estudanteId, motores, portas, estimar }),
    limiar: LIMIAR_INICIAL,
    estimar,
    gerarFronteira: deps.gerarFronteira ?? (() => gerarFronteira()),
    ...(deps.agora === undefined ? {} : { agora: deps.agora }),
    versaoInstrucoes: deps.versaoInstrucoes,
    leituraDeUso: deps.leituraDeUso,
    lerDivergencias: deps.lerDivergencias,
    consentimentoDaPlataforma: async () => true,
    consentimentoVigente: async () => true,
    versaoDoConsentimento: "medicao",
    registrarMedicao: true,
  });
  return (pedido) => interno({ estudanteId: ESTUDANTE_DE_MEDICAO, pergunta: pedido.pergunta });
}

type Ambiente = Record<string, string | undefined>;

/**
 * A composição do PROCESSO do arnês: a configuração do ambiente (`ASSISTENTE_MOTORES`, chave por nome), a recuperação e a leitura de
 * `ref` pela `porta` do snapshot do Acervo (a mesma da identidade, plano 04-33) e o roteador real. `versaoDeInstrucoesDoApp` lança em
 * configuração quebrada (nunca a versão do Assistente fechado). Nenhuma chamada a provedor acontece aqui: só quando `gerar` roda.
 */
export function montarPerguntarDeMedicaoDoProcesso(opcoes: {
  ambiente?: Ambiente;
  porta: DependenciasDeMedicao["porta"];
  glossario: DependenciasDeMedicao["glossario"];
}): { perguntar: PerguntarDeMedicao; versaoInstrucoes: string; modelo: string } {
  const ambiente = opcoes.ambiente ?? process.env;
  const composicao = montarPortasDoApp(ambiente);
  const modelo = composicao.descricao?.modelo;
  if (modelo === undefined) throw new Error("medicao: sem motor configurado (Assistente fechado)");
  const versaoInstrucoes = versaoDeInstrucoesDoApp(ambiente);
  return {
    modelo,
    versaoInstrucoes,
    perguntar: fabricarPerguntarDeMedicao({
      composicao,
      versaoInstrucoes,
      glossario: opcoes.glossario,
      recuperarLexical: fabricarRecuperar(opcoes.porta),
      recuperarVetor: fabricarRecuperarVetor(opcoes.porta),
      porta: opcoes.porta,
      responder: responderDoRoteador,
      lerDivergencias: lerDivergenciasDaPergunta,
      leituraDeUso: {
        lerConfiguracao,
        lerProvedor,
        lerUsoDoEstudante,
        lerUsoDaJanela,
        estadoDoDisjuntor,
      },
    }),
  };
}
