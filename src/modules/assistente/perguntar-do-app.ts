import { comAssistente } from "@/db/com-assistente";
import { registrarErro } from "@/lib/registro";
import { temConsentimentoAtual } from "@/modules/privacidade/consentimento";
import { consentimentoVigente } from "./consentimento-assistente";
import { detectarCrise } from "./crise";
import { estadoDoDisjuntor } from "./disjuntor";
import { lerDivergenciasDaPergunta } from "./divergencias";
import { expandirConsulta } from "./expansao";
import { glossarioDoApp } from "./glossario-do-app";
import { gerarFronteira } from "./instrucoes";
import { LIMIAR_DE_SIMILARIDADE, LIMIAR_INICIAL } from "./limiar";
import { lerConfiguracao, lerProvedor, lerUsoDaJanela, lerUsoDoEstudante } from "./livro-de-cota";
import { type DescricaoDosMotores, montarPortasDoApp, type PortasDoApp } from "./motores-do-app";
import { estimarUnidades, neuronsDe } from "./neurons";
import {
  type DependenciasDoOrquestrador,
  fabricarPerguntar,
  type LeituraDeUso,
  type PedidoDePergunta,
  type SaidaDoOrquestrador,
} from "./orquestrador";
import type { PortaDeProvedor } from "./porta";
import type { PortaDeEmbeddings, ResultadoDeEmbutir } from "./porta-embeddings";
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
function configuracaoDeRecuperacao(embeddings: DescricaoDosMotores["embeddings"]): ObjetoJson {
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

/** Entrada mínima que o roteador exige de `maxTokens` (embeddings não geram texto: o campo só cumpre o contrato do pedido). */
const MAX_TOKENS_DO_PEDIDO_DE_EMBEDDINGS = 1;

/**
 * A porta de embeddings GUARDADA pelo roteador (correção pós-Codex do plano 04-26a): NENHUMA chamada ao provedor de embeddings sai sem
 * passar pelas mesmas guardas do chat, na mesma ordem: interruptor, cota diária do Estudante, limites do provedor, disjuntor, pedidos e
 * unidades por janela (a reserva é a estimativa pela tabela de neurons do modelo de embeddings, conciliada depois com o uso relatado,
 * convertido em neurons), e o slot de concorrência. Qualquer estado que não seja `ok` degrada o braço vetorial (`ok: false`), sem tocar a
 * porta; a pergunta nunca vai a registro, a erro nem a retorno de falha. `cotaConsumida` diz se o ROTEADOR gastou a unidade do Estudante
 * (informado por ele, em qualquer desfecho: serviu, falhou, rejeitou ou recusou por ocupado), para o chat do MESMO pedido não cobrar de novo.
 */
function guardarEmbeddings(
  porta: PortaDeEmbeddings,
  estudanteId: string,
  responder: DependenciasDoOrquestrador["responder"],
): {
  porta: PortaDeEmbeddings;
  cotaConsumida: () => boolean;
  bloqueio: () => "desligado" | "cota_do_estudante" | undefined;
} {
  let consumida = false;
  let bloqueado: "desligado" | "cota_do_estudante" | undefined;
  return {
    cotaConsumida: () => consumida,
    bloqueio: () => bloqueado,
    porta: {
      id: porta.id,
      modelo: porta.modelo,
      dimensao: porta.dimensao,
      async embutir(textos, sinal): Promise<ResultadoDeEmbutir> {
        const indisponivel: ResultadoDeEmbutir = { ok: false, erro: { classe: "indisponivel" } };
        let achado: ResultadoDeEmbutir | undefined;
        const caracteres = textos.reduce((soma, t) => soma + t.length, 0);
        const unidadesEstimadas = estimarUnidades({
          modelo: porta.modelo,
          caracteresDeEntrada: caracteres,
          maxTokens: 0,
        });
        // A "chamada" do roteador é a de embeddings; o resultado verdadeiro fica guardado aqui e o uso vai ao roteador em neurons.
        const adaptada: PortaDeProvedor = {
          id: porta.id,
          async gerar(pedido) {
            // O prazo do roteador aborta o sinal DELE; a chamada de embeddings obedece aos dois (o do roteador e o de quem pediu), ou
            // continuaria depois do prazo e o slot expiraria com o provedor ainda ocupado.
            const r = await porta.embutir(textos, AbortSignal.any([sinal, pedido.sinal]));
            achado = r;
            if (!r.ok) return { ok: false, erro: r.erro };
            const { uso } = r.valor;
            const tokens = uso.entrada ?? uso.total;
            const neurons =
              tokens === null ? null : Math.max(1, neuronsDe(porta.modelo, tokens, 0));
            return {
              ok: true,
              valor: {
                texto: "embeddings",
                fim: "stop",
                modelo: r.valor.modelo,
                uso: {
                  entrada: neurons,
                  saida: 0,
                  total: neurons,
                  origem: uso.origem,
                  unidades: neurons,
                },
              },
            };
          },
        };
        const dado = await responder({
          estudanteId,
          mensagens: [{ papel: "user", conteudo: "embeddings" }],
          motores: [porta.id],
          portas: { [porta.id]: adaptada },
          unidadesEstimadas,
          maxTokens: MAX_TOKENS_DO_PEDIDO_DE_EMBEDDINGS,
          // O consumo é o que o ROTEADOR informa (em todo desfecho), não o sucesso da chamada.
          aoConsumirCotaDoEstudante: () => {
            consumida = true;
          },
        });
        // O bloqueio político (interruptor, cota do Estudante) é guardado para o orquestrador devolvê-lo; o resto só degrada o vetor.
        if (dado.estado === "desligado" || dado.estado === "cota_do_estudante")
          bloqueado = dado.estado;
        if (dado.estado !== "ok" || achado === undefined) return indisponivel;
        return achado;
      },
    },
  };
}

/**
 * A recuperação do app (plano 04-26a): HÍBRIDA quando há porta de embeddings, lexical declarada quando não há. Em ambos os casos o
 * orquestrador recebe `{ trechos, melhorDistancia, bracosUsados, vetorIndisponivel }`; sem a porta, `vetorIndisponivel` é verdadeiro
 * (a degradação é declarada, nunca silêncio). A pergunta só entra no braço vetorial (é dado pessoal e sai para o provedor de embeddings,
 * declarado no consentimento); o lexical recebe só as consultas expandidas. A saída para o provedor de embeddings passa SEMPRE pelo
 * roteador (`guardarEmbeddings`): interruptor, cota, livro e slot valem antes de qualquer chamada.
 */
export function fabricarRecuperacaoDoApp(deps: {
  embeddings: DepsDaRecuperacaoHibrida["embutir"] | null;
  recuperarLexical: DepsDaRecuperacaoHibrida["recuperarLexical"];
  recuperarVetor: DepsDaRecuperacaoHibrida["recuperarVetor"];
  porta: DepsDaRecuperacaoHibrida["porta"];
  /** O `responder` do roteador: as guardas de TODA saída para o provedor. */
  responder: DependenciasDoOrquestrador["responder"];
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
        cotaDoEstudanteConsumida: false,
      };
    };
  }
  return async ({ estudanteId, pergunta, consultaPt, consultaEn }) => {
    const guardada = guardarEmbeddings(embeddings, estudanteId, deps.responder);
    const hibrida = fabricarRecuperarHibrida({
      embutir: guardada.porta,
      recuperarLexical: deps.recuperarLexical,
      recuperarVetor: deps.recuperarVetor,
      porta: deps.porta,
      bracos: BRACOS_PADRAO,
    });
    const r = await hibrida({ pergunta, consultaPt, consultaEn });
    return {
      trechos: r.trechos,
      melhorDistancia: r.melhorDistancia,
      bracosUsados: r.bracosUsados,
      vetorIndisponivel: r.vetorIndisponivel,
      cotaDoEstudanteConsumida: guardada.cotaConsumida(),
      ...(guardada.bloqueio() === undefined ? {} : { bloqueio: guardada.bloqueio() }),
    };
  };
}

/** Os consentimentos reais: o aviso da plataforma (PRIV-01) e o texto do Assistente (ASST-15), ambos pelo papel do Estudante. */
const CONSENTIMENTOS = {
  consentimentoDaPlataforma: (estudanteId: string) => temConsentimentoAtual(estudanteId),
  consentimentoVigente: (estudanteId: string) => consentimentoVigente(estudanteId),
  versaoDoConsentimento: VERSAO_DO_CONSENTIMENTO,
  // As Divergências autoradas da pergunta pessoal (plano 04-29): leitura de `conteudo` pelo papel do APLICATIVO, nunca pelo do Assistente.
  lerDivergencias: lerDivergenciasDaPergunta,
} as const;

/**
 * A leitura do uso para a cota com hora de volta e a parada perto do fim do crédito (plano 04-30): só as funções de LEITURA do livro e o
 * estado do disjuntor, pelo papel do Assistente. Sem escrita nova.
 */
const LEITURA_DE_USO: LeituraDeUso = {
  lerConfiguracao,
  lerProvedor,
  lerUsoDoEstudante,
  lerUsoDaJanela,
  estadoDoDisjuntor,
};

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
      responder,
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
    leituraDeUso: LEITURA_DE_USO,
    ...CONSENTIMENTOS,
  });
}

/** A pergunta do app, com a configuração do processo. */
export const perguntarDoApp: PerguntarDoApp = (pedido) => montarPerguntarDoApp()(pedido);
