import { comAssistente } from "@/db/com-assistente";
import { registrarErro } from "@/lib/registro";
import { temConsentimentoAtual } from "@/modules/privacidade/consentimento";
import { consentimentoVigente } from "./consentimento-assistente";
import { detectarCrise } from "./crise";
import { expandirConsulta } from "./expansao";
import { glossarioDoApp } from "./glossario-do-app";
import { gerarFronteira } from "./instrucoes";
import { LIMIAR_DE_SIMILARIDADE, LIMIAR_INICIAL } from "./limiar";
import { type DescricaoDosMotores, montarPortasDoApp, type PortasDoApp } from "./motores-do-app";
import { estimarUnidades } from "./neurons";
import {
  type DependenciasDoOrquestrador,
  fabricarPerguntar,
  type PedidoDePergunta,
  type SaidaDoOrquestrador,
} from "./orquestrador";
import { recuperar } from "./recuperacao";
import {
  BRACOS_PADRAO,
  type DepsDaRecuperacaoHibrida,
  fabricarRecuperarHibrida,
  fabricarRecuperarVetor,
  K_DO_RRF,
  K_POR_BRACO,
  TOP_DA_FUSAO,
} from "./recuperar-hibrida";
import { responder } from "./roteador";
import { VERSAO_DO_CONSENTIMENTO } from "./texto-de-consentimento";
import { criarVerificadorPorModelo } from "./verificador-semantico-modelo";
import { calcularVersaoDeInstrucoes, type ObjetoJson } from "./versao-de-instrucoes";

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
// Recuperação e versão (plano 04-26a, ASST-04, ASST-13):
// - com `embeddings` no motor, a recuperação é a HÍBRIDA (lexical e vetor, fundidos por RRF; o grafo fica desligado, `BRACOS_PADRAO`); sem
//   `embeddings` é só a lexical e o retorno DECLARA `vetorIndisponivel` (a degradação é por braço e nunca em silêncio). A porta de
//   embeddings é a do MESMO motor configurado (`motores-do-app.ts`);
// - `versaoDeInstrucoesDoApp` é a ÚNICA fonte da versão de instruções: o orquestrador (`meta`), o painel do Admin (04-31b) e o `atestar`
//   (04-43) a chamam; `calcularVersaoDeInstrucoes` só é chamada AQUI (um teste varre `src` e `scripts`). Sem motor, ou com modelo sem
//   preço, ela LANÇA: não existe versão atestável de uma configuração quebrada.

/**
 * O Assistente fechado (configuração ausente, desligada ou inválida) não tem versão de instruções: esta constante não é um hash
 * (o portão do gabarito exige 64 hexadecimais), então nenhum atestado a aceitaria. Só aparece na `meta` do `desligado` e da crise.
 */
export const VERSAO_DE_INSTRUCOES_DO_ASSISTENTE_FECHADO = "assistente-fechado";

/** A configuração de recuperação que entra na versão: braços, tamanhos da fusão, limiar de similaridade e os embeddings. */
function configuracaoDeRecuperacao(
  embeddings: { modelo: string; dimensao: number } | null,
): ObjetoJson {
  return {
    bracos: {
      lexical: BRACOS_PADRAO.lexical,
      vetor: BRACOS_PADRAO.vetor,
      grafo: BRACOS_PADRAO.grafo,
    },
    kPorBraco: K_POR_BRACO,
    topDaFusao: TOP_DA_FUSAO,
    kDoRrf: K_DO_RRF,
    // Sempre presente (`null` enquanto não calibrado): `null` e chave ausente dão hashes diferentes, e a forma é uma só.
    limiarDeSimilaridade: LIMIAR_DE_SIMILARIDADE,
    embeddings,
  };
}

/** A versão de instruções da configuração composta: o ÚNICO ponto que chama `calcularVersaoDeInstrucoes`. */
function versaoDaDescricao(descricao: DescricaoDosMotores): string {
  return calcularVersaoDeInstrucoes({
    motor: descricao.motor,
    modelo: descricao.modelo,
    parametrosDoMotor: descricao.parametrosDoMotor,
    recuperacao: configuracaoDeRecuperacao(descricao.embeddings),
  });
}

/**
 * A versão de instruções do app, a partir da configuração do ambiente: 64 hexadecimais (`sha256`). Lança `ModeloSemPrecoError`, erro de
 * configuração ou `ErroDeVersaoDeInstrucoes` (texto fixo); sem motor lança também: sem motor ou com configuração quebrada não há versão.
 * O orquestrador usa a MESMA função de `versaoDaDescricao` sobre a composição que de fato roda.
 */
export function versaoDeInstrucoesDoApp(ambiente: Ambiente = process.env): string {
  const { descricao } = montarPortasDoApp(ambiente);
  if (descricao === undefined) {
    throw new Error("ASSISTENTE_MOTORES vazia: sem motor não há versão de instruções");
  }
  return versaoDaDescricao(descricao);
}

export type PerguntarDoApp = (pedido: PedidoDePergunta) => Promise<SaidaDoOrquestrador>;

type Ambiente = Record<string, string | undefined>;

/** A estimativa pelo maior preço entre os modelos dos motores (a lista não é vazia: a composição fechada não usa esta função). */
function estimadorPeloMaiorPreco(
  modelos: readonly string[],
): DependenciasDoOrquestrador["estimar"] {
  return (entrada) => Math.max(...modelos.map((modelo) => estimarUnidades({ modelo, ...entrada })));
}

/**
 * A recuperação do app (plano 04-26a): HÍBRIDA quando há porta de embeddings, lexical declarada quando não há. Em ambos os casos o
 * orquestrador recebe `{ trechos, melhorDistancia, bracosUsados, vetorIndisponivel }`; sem a porta, `vetorIndisponivel` é verdadeiro
 * (a degradação é declarada, nunca silêncio). A pergunta só entra no braço vetorial (é dado pessoal e sai para o provedor de embeddings,
 * declarado no consentimento); o lexical recebe só as consultas expandidas.
 */
export function fabricarRecuperacaoDoApp(deps: {
  embeddings: DepsDaRecuperacaoHibrida["embutir"] | null;
  recuperarLexical: DepsDaRecuperacaoHibrida["recuperarLexical"];
  recuperarVetor: DepsDaRecuperacaoHibrida["recuperarVetor"];
  porta: DepsDaRecuperacaoHibrida["porta"];
}): DependenciasDoOrquestrador["recuperar"] {
  const { embeddings } = deps;
  if (embeddings === null) {
    return async ({ consultaPt, consultaEn, limite }) => {
      const trechos = await deps.recuperarLexical({ consultaPt, consultaEn, limite });
      return {
        trechos,
        melhorDistancia: null,
        bracosUsados: trechos.length > 0 ? ["lexical"] : [],
        vetorIndisponivel: true,
      };
    };
  }
  const hibrida = fabricarRecuperarHibrida({
    embutir: embeddings,
    recuperarLexical: deps.recuperarLexical,
    recuperarVetor: deps.recuperarVetor,
    porta: deps.porta,
    bracos: BRACOS_PADRAO,
  });
  return async ({ pergunta, consultaPt, consultaEn }) => {
    const r = await hibrida({ pergunta, consultaPt, consultaEn });
    return {
      trechos: r.trechos,
      melhorDistancia: r.melhorDistancia,
      bracosUsados: r.bracosUsados,
      vetorIndisponivel: r.vetorIndisponivel,
    };
  };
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
    recuperar: async () => ({
      trechos: [],
      melhorDistancia: null,
      bracosUsados: [],
      vetorIndisponivel: false,
    }),
    responder: async () => ({ estado: "desligado" }),
    motores: [],
    portas: {},
    criarVerificador: () => ({ sustenta: async () => "incerto" }),
    limiar: LIMIAR_INICIAL,
    estimar: () => 1,
    versaoInstrucoes: VERSAO_DE_INSTRUCOES_DO_ASSISTENTE_FECHADO,
    ...CONSENTIMENTOS,
  });
  return async (pedido) => {
    const saida = await interno(pedido);
    if (saida.resposta.estado === "crise") return saida;
    return {
      resposta: { estado: "desligado" },
      meta: {
        motor: null,
        versaoInstrucoes: VERSAO_DE_INSTRUCOES_DO_ASSISTENTE_FECHADO,
        bracosUsados: [],
        vetorIndisponivel: false,
      },
    };
  };
}

/** Monta a pergunta do app com a configuração do ambiente dado. Nunca lança por configuração: ela inválida vira o Assistente fechado. */
export function montarPerguntarDoApp(ambiente: Ambiente = process.env): PerguntarDoApp {
  let composicao: PortasDoApp;
  let versaoInstrucoes: string;
  try {
    composicao = montarPortasDoApp(ambiente);
    // Composição vazia é o Assistente fechado (sem erro); com motor, a versão real é a da composição que de fato roda, calculada pelo
    // mesmo `versaoDaDescricao` que `versaoDeInstrucoesDoApp` (a que o Admin e o atestado leem).
    versaoInstrucoes =
      composicao.descricao === undefined ? "" : versaoDaDescricao(composicao.descricao);
  } catch (erro) {
    registrarErro("assistente-configuracao", erro);
    return perguntarFechado();
  }
  const { motores, portas, modelos, embeddings = null } = composicao;
  if (motores.length === 0) return perguntarFechado();

  const glossario = glossarioDoApp();
  const estimar = estimadorPeloMaiorPreco(motores.map((id) => modelos[id] as string));
  return fabricarPerguntar({
    detectarCrise,
    expandir: (consulta) => expandirConsulta(consulta, glossario),
    recuperar: fabricarRecuperacaoDoApp({
      embeddings,
      recuperarLexical: recuperar,
      recuperarVetor: fabricarRecuperarVetor(comAssistente),
      porta: comAssistente,
    }),
    responder,
    motores,
    portas,
    criarVerificador: (estudanteId) =>
      criarVerificadorPorModelo({ responder, estudanteId, motores, portas, estimar }),
    limiar: LIMIAR_INICIAL,
    estimar,
    gerarFronteira: () => gerarFronteira(),
    versaoInstrucoes,
    ...CONSENTIMENTOS,
  });
}

/** A pergunta do app, com a configuração do processo. */
export const perguntarDoApp: PerguntarDoApp = (pedido) => montarPerguntarDoApp()(pedido);
