import { registrarErro } from "@/lib/registro";
import { temConsentimentoAtual } from "@/modules/privacidade/consentimento";
import { consentimentoVigente } from "./consentimento-assistente";
import { detectarCrise } from "./crise";
import { expandirConsulta } from "./expansao";
import { glossarioDoApp } from "./glossario-do-app";
import { gerarFronteira } from "./instrucoes";
import { LIMIAR_INICIAL } from "./limiar";
import { montarPortasDoApp } from "./motores-do-app";
import { estimarUnidades } from "./neurons";
import {
  type DependenciasDoOrquestrador,
  fabricarPerguntar,
  type PedidoDePergunta,
  type SaidaDoOrquestrador,
} from "./orquestrador";
import { recuperar } from "./recuperacao";
import { responder } from "./roteador";
import { VERSAO_DO_CONSENTIMENTO } from "./texto-de-consentimento";
import { criarVerificadorPorModelo } from "./verificador-semantico-modelo";

// Composição real do Assistente para o app (plano 04-12b, TRACER 2 de 3, ASST-01, ASST-02, ASST-03, PRIV-04): monta o orquestrador com as
// dependências de produção — crise, expansão com o glossário, recuperação lexical, roteador, portas dos motores por configuração,
// verificador por modelo (a SEGUNDA porta de TODA afirmação, AD-13), limiar, fronteira e estimativa de neurons — e devolve a função que a
// Server Action chama. Nada aqui fala com o provedor: quem fala é a porta, dentro de `gerar`.
//
// A configuração é lida a CADA pedido (`process.env` só como padrão do parâmetro, que os testes trocam): `montarPortasDoApp` LANÇA em
// configuração inválida (texto fixo, sem valor lido nem chave). Isso é tratado como Assistente FECHADO: registra só contexto e classe e
// segue com a composição fechada, que responde `desligado`. Fechado, a CRISE continua sendo a primeira decisão (T-04-22: a ajuda não
// depende de provedor, de cota nem de interruptor): a composição fechada passa pelo mesmo orquestrador, com recuperação vazia e roteador
// que só diz `desligado`, e o único resultado que sobrevive além do `desligado` é a crise.
//
// A estimativa de unidades é a do MAIOR preço entre os motores configurados: o roteador tenta até dois motores em ordem e reserva as
// unidades ANTES da chamada (o uso real corrige depois); com mais de um motor, reservar pelo primeiro faltaria se o segundo servisse.
//
// Consentimentos (plano 04-22): os dois (o aviso da plataforma e o texto do Assistente) são dependências do orquestrador e valem nas DUAS
// composições, a aberta e a fechada: a ordem (crise, depois consentimento) mora no orquestrador e não depende de qual composição responde.
//
// Privacidade (PRIV-04): a pergunta nunca é argumento de registro, de erro nem de retorno de falha; este arquivo não escreve em saída alguma.
//
// debt: o roteador não expõe o motivo de parada (`fim`) em `Resposta`; o orquestrador infere o corte por `uso.saida` (plano 04-11, desvio 2).
// Quem editar o roteador deve expor `fim` e trocar a inferência pelo dado.
//
// ADIADO: a versão de instruções por hash (hoje a constante provisória abaixo).
// RAZÃO:  3 dependência — o hash só existe depois do plano 04-23b.
// ONDE:   planos 04-23b (versão por hash) e 04-26a (troca aqui).

/** Versão provisória das instruções; o plano 04-26a a troca pela versão real, por hash. */
export const VERSAO_DE_INSTRUCOES_PROVISORIA = "v1-sem-hash";

export type PerguntarDoApp = (pedido: PedidoDePergunta) => Promise<SaidaDoOrquestrador>;

type Ambiente = Record<string, string | undefined>;

/** A estimativa pelo maior preço entre os modelos dos motores (a lista não é vazia: a composição fechada não usa esta função). */
function estimadorPeloMaiorPreco(
  modelos: readonly string[],
): DependenciasDoOrquestrador["estimar"] {
  return (entrada) => Math.max(...modelos.map((modelo) => estimarUnidades({ modelo, ...entrada })));
}

/** Os consentimentos reais: o aviso da plataforma (PRIV-01) e o texto do Assistente (ASST-15), ambos pelo papel do Estudante. */
const CONSENTIMENTOS = {
  consentimentoDaPlataforma: (estudanteId: string) => temConsentimentoAtual(estudanteId),
  consentimentoVigente: (estudanteId: string) => consentimentoVigente(estudanteId),
  versaoDoConsentimento: VERSAO_DO_CONSENTIMENTO,
} as const;

/**
 * O Assistente fechado: o mesmo orquestrador, sem recuperação e com roteador que só diz `desligado`. Crise sai como crise; pergunta
 * vazia ou longa demais continua sendo `PerguntaInvalidaError`; todo o resto vira `desligado`.
 */
function perguntarFechado(): PerguntarDoApp {
  const interno = fabricarPerguntar({
    detectarCrise,
    expandir: (consulta) => ({ consultaPt: consulta, consultaEn: "" }),
    recuperar: async () => [],
    responder: async () => ({ estado: "desligado" }),
    motores: [],
    portas: {},
    criarVerificador: () => ({ sustenta: async () => "incerto" }),
    limiar: LIMIAR_INICIAL,
    estimar: () => 1,
    versaoInstrucoes: VERSAO_DE_INSTRUCOES_PROVISORIA,
    ...CONSENTIMENTOS,
  });
  return async (pedido) => {
    const saida = await interno(pedido);
    if (saida.resposta.estado === "crise") return saida;
    return {
      resposta: { estado: "desligado" },
      meta: { motor: null, versaoInstrucoes: VERSAO_DE_INSTRUCOES_PROVISORIA },
    };
  };
}

/** Monta a pergunta do app com a configuração do ambiente dado. Nunca lança por configuração: ela inválida vira o Assistente fechado. */
export function montarPerguntarDoApp(ambiente: Ambiente = process.env): PerguntarDoApp {
  let composicao: ReturnType<typeof montarPortasDoApp>;
  try {
    composicao = montarPortasDoApp(ambiente);
  } catch (erro) {
    registrarErro("assistente-configuracao", erro);
    return perguntarFechado();
  }
  const { motores, portas, modelos } = composicao;
  if (motores.length === 0) return perguntarFechado();

  const glossario = glossarioDoApp();
  const estimar = estimadorPeloMaiorPreco(motores.map((id) => modelos[id] as string));
  return fabricarPerguntar({
    detectarCrise,
    expandir: (consulta) => expandirConsulta(consulta, glossario),
    recuperar,
    responder,
    motores,
    portas,
    criarVerificador: (estudanteId) =>
      criarVerificadorPorModelo({ responder, estudanteId, motores, portas, estimar }),
    limiar: LIMIAR_INICIAL,
    estimar,
    gerarFronteira: () => gerarFronteira(),
    versaoInstrucoes: VERSAO_DE_INSTRUCOES_PROVISORIA,
    ...CONSENTIMENTOS,
  });
}

/** A pergunta do app, com a configuração do processo. */
export const perguntarDoApp: PerguntarDoApp = (pedido) => montarPerguntarDoApp()(pedido);
