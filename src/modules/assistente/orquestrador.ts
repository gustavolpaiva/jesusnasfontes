import { analisar } from "./analisador";
import { afirmacaoExibida, citacaoDoTrecho, ErroDeCitacaoExibida } from "./citacao-exibida";
import type {
  AfirmacaoExibida,
  BracoDeRecuperacao,
  DivergenciaExibida,
  MetaDoPedido,
  RespostaDoAssistente,
} from "./contrato";
import { exaustivo } from "./contrato";
import { decidirCredito, proximaMeiaNoiteUtc } from "./credito";
import type { ResultadoDeCrise } from "./crise";
import type { EstadoDoDisjuntor } from "./disjuntor";
import type { ConsultaExpandida } from "./expansao";
import {
  gerarFronteira as gerarFronteiraPadrao,
  MAX_CARACTERES_DA_PERGUNTA,
  MAX_CARACTERES_NO_PEDIDO_DO_PROMPT,
  MAX_TRECHOS,
  montarMensagens,
  trechosSemFronteira,
} from "./instrucoes";
import { LIMIAR_DE_SIMILARIDADE } from "./limiar";
import type { Configuracao, Janela, Provedor } from "./livro-de-cota";
import { ehPerguntaPessoal } from "./pessoal";
import type { PortaDeProvedor } from "./porta";
import {
  type PedidoDeRecuperacao,
  paraTrechosDoValidador,
  type TrechoRecuperado,
} from "./recuperacao";
import type { PedidoDoRoteador, Resposta } from "./roteador";
import { PESSOAL } from "./textos";
import { type Limiar, type Veredito, validarComSemantico } from "./validador-citacao";
import type { VerificadorSemantico } from "./verificador-semantico";

// Orquestrador do Assistente (plano 04-11, TRACER 1 de 3; ASST-01, ASST-02, ASST-03, ASST-07; D-25): a pergunta do Estudante percorre,
// NESTA ordem, a crise, a recuperação, as mensagens, o roteador, o analisador estrito e o validador (com o verificador semântico) e
// sai como UMA resposta do contrato, com a Citação lida do banco por `paragrafoId` (nunca do texto do modelo).
//
// Ordem e o porquê de cada passo:
//   1. a pergunta é aparada e não pode ser vazia; a CRISE é decidida antes de qualquer outra coisa, inclusive do limite de tamanho (uma
//      pergunta longa que declara risco recebe a ajuda, não um erro). Acusou: devolve `crise` e NADA mais roda (sem recuperação, sem
//      consentimento, sem cota, sem livro, sem provedor), porque a ajuda não pode depender de provedor, de cota nem de interruptor
//      (T-04-22, Armadilha 1). A crise não guarda a pergunta, o modo nem a hora (AD-05);
//   2. a pergunta tem de ter de 1 a 2.000 caracteres, senão `PerguntaInvalidaError`, de texto fixo e sem eco;
//   3. os DOIS consentimentos, sempre DEPOIS da crise (plano 04-22, ASST-15, T-04-59, T-04-60): primeiro o da plataforma (sem ele
//      `ConsentimentoDaPlataformaPendenteError`, que a Server Action traduz em levar o Estudante à tela de aceite), depois o do
//      Assistente (sem ele devolve `consentimento` com a versão atual). Nenhum dos dois atrasa a ajuda de crise: ela já saiu no passo 1,
//      e a ordem mora AQUI, no orquestrador, para que nenhum ponto de entrada (ação, rota, script) consiga pôr o consentimento, a cota ou a
//      sessão com consentimento na frente da crise. Sem consentimento: nada é recuperado, o livro não muda e o provedor não é chamado;
//   4. recuperação (até 8 trechos; a dependência é a híbrida, texto mais vetor, ou a lexical declarada, plano 04-26a). Ela devolve os
//      trechos, a distância do topo do vetor (do plano 04-26b), os braços que responderam e se o vetor ficou indisponível; os dois últimos
//      vão à `meta`, nunca ao Estudante, ao modelo nem ao histórico. Zero trechos devolve `sem_fonte` sem chamar o provedor (poupa a
//      chamada; a recusa nunca depende só de busca vazia: o plano 04-26b acrescenta as outras camadas);
//   4b. CAMADA 1 da recusa (plano 04-26b): com `limiarDeSimilaridade` configurado e a distância do topo do vetor ACIMA dele, devolve
//      `sem_fonte` ANTES de montar mensagens e de chamar o roteador: só poupa a geração (zero provedor, zero cota, zero unidades). Nasce
//      desligada (`null`, não calibrada: só o SP-10 a define); sem braço vetorial (`melhorDistancia` nulo) ela não age. As outras duas
//      camadas existem sem ela: (2) `SEM_FONTE` do modelo (passo 7) e (3) zero afirmações sobreviventes ao validador (passo 9), a rede de
//      segurança, que não depende de calibração nem de a busca vir vazia;
//   5. `trechosSemFronteira` é a lista ÚNICA: o prompt e o conjunto que o validador recebe saem dela (o modelo nunca cita o que não viu e
//      o validador nunca aceita o que o modelo não viu);
//   6. o roteador decide interruptor, cota e provedor; os quatro estados que não são `ok` viram os estados do contrato;
//   7. o texto do modelo passa pelo analisador estrito (recusa `SEM_FONTE` vira `sem_fonte`);
//   8. CADA afirmação passa por `validarComSemantico` sozinha; só as aceitas viram `AfirmacaoExibida`, com a Citação do banco; as outras
//      só são contadas;
//   9. nenhuma aceita vira `sem_fonte` com a contagem; senão, `resposta`.
//
// MODO PESSOAL (plano 04-29, ASST-06): a pergunta pessoal ou de fé é reconhecida por DUAS vias que bastam sozinhas, a heurística
// (`ehPerguntaPessoal`, decidida só DEPOIS da crise e dos consentimentos) e o rótulo `MODO: pessoal` do modelo (analisador). Reconhecida
// por qualquer uma, o desfecho é `pessoal` e NUNCA `sem_fonte`: as Citações LITERAIS do banco dos trechos que o validador aceitou
// (zero ou mais; o texto do modelo NUNCA é exibido, serve só para escolher o trecho), as Divergências
// AUTORADAS lidas do conteúdo pelo papel do aplicativo (`lerDivergencias`, nada do modelo) e `semLeituraConfessional` quando não há
// Divergência que combine; o aviso fixo de que a decisão é da pessoa é texto da tela (`textos.ts`). Vale para a recusa do modelo, para a
// camada 1 e para a recuperação vazia, sem chamar o provedor onde ele não seria chamado. O que não vira `pessoal`: o bloqueio político
// e os estados do roteador (desligado, ocupado, cota, indisponível), que dizem a verdade sobre o porquê de não haver resposta.
//
// O histórico NÃO é gravado aqui: quem grava (a Server Action) usa só a resposta que saiu daqui já validada, e a crise nunca é gravada.
//
// Privacidade (PRIV-04, regra 2 da Fase 4): a pergunta do Estudante é dado pessoal e nunca vai a log, a erro nem a retorno. O módulo não
// escreve em saída alguma, não registra a pergunta e não lê o ambiente nem importa nada de `src/app`; os erros são de texto fixo e sem
// `cause`. A composição real (motores, portas, livro, glossário, embeddings) é dos planos 04-12a e 04-12b: aqui tudo entra por `deps`.
//
// COTA E CRÉDITO (plano 04-30, ASST-09, ASST-10, AD-11): com `leituraDeUso`, entre os consentimentos e a recuperação, o orquestrador lê
// (SÓ LEITURA, nunca escreve) e decide antes de gastar qualquer coisa: interruptor desligado; cota do dia do Estudante esgotada (com
// `usadas`, `limite` e a volta à meia-noite de São Paulo); disjuntor aberto (`cota_do_provedor` quando ele reabre às 00:00 UTC, que são 21:00
// em Brasília; `motor` nos outros casos); e o crédito perto do fim (`credito_perto_do_fim`, `decidirCredito`: neurons do dia, ou do mês, mais a
// estimativa chegando a 90%). Tudo isso ANTES da recuperação (que também sai para o provedor) e do roteador: um aviso nunca gasta a cota do
// Estudante. O roteador continua sendo o portão ATÔMICO (a leitura não é trava): se a leitura deixou passar e ele recusa, o estado dele é
// preenchido com a leitura do livro (`usadas`, `limite`) e do disjuntor. FALHA DE LEITURA É `indisponivel` (nunca passa, nunca vira um
// número inventado), sem a pergunta em erro nem em log. Sem `leituraDeUso` (só testes antigos) os estados voltam com os campos neutros;
// a composição do app sempre a fornece.
//
// ADIADO: devolver a cota do Estudante e o consumo do provedor quando o pedido termina sem resposta (`ocupado`, `indisponivel` depois de o
//         roteador gastar a unidade); crédito mensal automático por provedor.
// RAZÃO:  3 dependência — o livro não tem operação de devolução (criá-la muda o contrato dele; roteador.ts, ADIADO, plano 03-72).
// ONDE:   CONTEXT.md (deferred) e plano 03-72; o erro é para o lado conservador (gasta, nunca deixa passar).

/** Tamanho de saída pedido ao modelo; é o teto de `maxTokens` do pedido e o que a estimativa de unidades reserva (SP-13 mede o real). */
export const MAX_TOKENS_DA_RESPOSTA = 1_024;
/** Quantos trechos a recuperação traz (o mesmo teto do prompt). */
export const LIMITE_DE_TRECHOS_RECUPERADOS = MAX_TRECHOS;

const DESLOCAMENTO_DE_SAO_PAULO_MS = 3 * 60 * 60 * 1_000;
const DIA_MS = 24 * 60 * 60 * 1_000;
const UM_MINUTO_MS = 60 * 1_000;

/** Pergunta vazia ou fora de 1 a 2.000 caracteres. Texto fixo: nunca ecoa a pergunta nem o tamanho que ela tinha. */
export class PerguntaInvalidaError extends Error {
  constructor() {
    super("pergunta invalida: precisa ter de 1 a 2000 caracteres");
    this.name = "PerguntaInvalidaError";
  }
}

export type EtapaDoErro =
  | "consentimento"
  | "recuperacao"
  | "mensagens"
  | "roteador"
  | "validacao"
  | "inesperada";

/**
 * O Estudante não tem o consentimento da versão atual do aviso da PLATAFORMA (PRIV-01). Só é lançado DEPOIS da crise: a Server Action
 * traduz em levar à tela de aceite (a guarda única da sessão), nunca antes de a ajuda de crise ter saído. Texto fixo, sem dado pessoal.
 */
export class ConsentimentoDaPlataformaPendenteError extends Error {
  constructor() {
    super("consentimento da plataforma pendente");
    this.name = "ConsentimentoDaPlataformaPendenteError";
  }
}

/**
 * Erro inesperado do pipeline. Texto fixo, sem `cause`, sem a pergunta e sem o texto do modelo; só a ETAPA onde falhou (conjunto
 * fechado), para o chamador registrar o contexto sem dado pessoal.
 */
export class ErroDoAssistente extends Error {
  readonly etapa: EtapaDoErro;
  constructor(etapa: EtapaDoErro) {
    super("falha ao responder a pergunta do assistente");
    this.name = "ErroDoAssistente";
    this.etapa = etapa;
  }
}

/**
 * O próximo dia do Estudante: a meia-noite de São Paulo seguinte ao instante dado (03:00Z; o Brasil não tem horário de verão desde 2019).
 * Sempre estritamente depois de `agora` (às 03:00Z em ponto vale a do dia seguinte). Pura.
 */
export function proximoDiaDeSaoPaulo(agora: Date): Date {
  const local = agora.getTime() - DESLOCAMENTO_DE_SAO_PAULO_MS;
  const diaLocal = Math.floor(local / DIA_MS);
  return new Date((diaLocal + 1) * DIA_MS + DESLOCAMENTO_DE_SAO_PAULO_MS);
}

/** O pedido da recuperação: as consultas expandidas (braço lexical) e a PERGUNTA inteira (braço vetorial a embute; é dado pessoal). */
export type PedidoDeRecuperacaoDoOrquestrador = PedidoDeRecuperacao & {
  pergunta: string;
  /** Quem pergunta: a saída da recuperação para o provedor (embeddings) passa pelo roteador e cobra a cota DELE. */
  estudanteId: string;
};

/** O que a recuperação devolve ao orquestrador (plano 04-26a). */
export type RecuperacaoDoOrquestrador = {
  trechos: TrechoRecuperado[];
  /**
   * A menor distância vetorial (a do topo) ou `null` sem braço vetorial. Alimenta a camada 1 da recusa (plano 04-26b):
   * `LIMIAR_DE_SIMILARIDADE` nasce `null` (desligada).
   */
  melhorDistancia: number | null;
  /** Os braços que RESPONDERAM. */
  bracosUsados: BracoDeRecuperacao[];
  /** O vetor não respondeu (sem embeddings, porta ou banco fora): a recuperação degradou para o lexical, declarado. */
  vetorIndisponivel: boolean;
  /**
   * A unidade da cota diária do Estudante já foi gasta pela saída da recuperação ao provedor (embeddings, pelo roteador): a chamada de chat
   * do MESMO pedido não cobra de novo (`semCotaDoEstudante`). Ausente vale falso: na dúvida o chat cobra (erro para o lado do custo).
   */
  cotaDoEstudanteConsumida?: boolean;
  /**
   * Bloqueio POLÍTICO que o roteador deu à saída da recuperação (interruptor desligado, cota do Estudante esgotada). Com recuperação
   * lexical vazia o orquestrador devolve ESTE estado, o mesmo que o chat devolveria, e não `sem_fonte`: "sem fonte" seria dizer que o
   * acervo não tem resposta quando quem barrou foi a política. Indisponibilidade técnica (falha, ocupado, disjuntor) não entra aqui:
   * ela só degrada o vetor. Ausente vale nenhum.
   */
  bloqueio?: "desligado" | "cota_do_estudante";
};

/**
 * O que o orquestrador LÊ do livro e do disjuntor para decidir cota e crédito (plano 04-30). Só leituras: o tipo não tem escrita, e o
 * papel do Assistente não ganhou privilégio algum. A composição do app a monta com as funções do livro e do disjuntor.
 */
export type LeituraDeUso = {
  lerConfiguracao: () => Promise<Configuracao>;
  lerProvedor: (id: string) => Promise<Pick<Provedor, "limiteUnidadesDia"> | null>;
  /** Do id da SESSÃO (parâmetro do orquestrador, nunca do formulário): cada leitura vê só a linha daquele Estudante (T-04-86). */
  lerUsoDoEstudante: (estudanteId: string) => Promise<number>;
  lerUsoDaJanela: (pedido: {
    provedor: string;
    dimensao: "unidades";
    janela: Extract<Janela, "dia" | "mes">;
  }) => Promise<number>;
  estadoDoDisjuntor: (provedor: string) => Promise<Pick<EstadoDoDisjuntor, "estado" | "abertoAte">>;
};

export type DependenciasDoOrquestrador = {
  /** `detectarCrise` de `crise.ts` (síncrona, sem E/S). */
  detectarCrise: (pergunta: unknown) => ResultadoDeCrise;
  /** `expandirConsulta` com o glossário; a composição real é do plano 04-12b. */
  expandir: (consultaPt: string) => ConsultaExpandida;
  recuperar: (pedido: PedidoDeRecuperacaoDoOrquestrador) => Promise<RecuperacaoDoOrquestrador>;
  /** O `responder` do roteador (ou um falso nos testes). */
  responder: (pedido: PedidoDoRoteador) => Promise<Resposta>;
  motores: readonly string[];
  portas: Readonly<Record<string, PortaDeProvedor>>;
  /** Um verificador por pedido do Estudante: a contagem de chamadas dele vale UM pedido (plano 04-07). */
  criarVerificador: (estudanteId: string) => VerificadorSemantico;
  limiar: Limiar;
  /** Unidades que a chamada reserva, a partir do tamanho da entrada e de `maxTokens`. */
  estimar: (entrada: { caracteresDeEntrada: number; maxTokens: number }) => number;
  /** 16 hexadecimais por pedido; só os testes trocam o gerador aleatório do servidor. */
  gerarFronteira?: () => string;
  agora?: () => Date;
  versaoInstrucoes: string;
  /**
   * Camada 1 da recusa (plano 04-26b): distância vetorial acima da qual a pergunta é `sem_fonte` sem chamar o provedor. Ausente vale
   * `LIMIAR_DE_SIMILARIDADE` (hoje `null`: desligada, NÃO calibrada). A composição do app nunca o troca (ele entra na versão de instruções);
   * só os testes injetam. Valor que não seja `null` nem número finito e não negativo é erro de configuração (lança na fábrica).
   */
  limiarDeSimilaridade?: number | null;
  /** O Estudante aceitou a versão atual do aviso da plataforma? Consultado DEPOIS da crise (plano 04-22). Só `true` libera. */
  consentimentoDaPlataforma: (estudanteId: string) => Promise<boolean>;
  /** O Estudante aceitou a versão atual do texto do Assistente? Consultado DEPOIS da crise e do aviso da plataforma. Só `true` libera. */
  consentimentoVigente: (estudanteId: string) => Promise<boolean>;
  /** A versão atual do texto do Assistente, devolvida no estado `consentimento` (a tela de aceite a mostra). */
  versaoDoConsentimento: string;
  /**
   * As Divergências autoradas mais próximas da pergunta pessoal (`lerDivergenciasDaPergunta`, papel do aplicativo; plano 04-29).
   * Ausente com pergunta pessoal é erro de configuração e FALHA ALTO (`ErroDoAssistente`): nunca vira "sem Leitura confessional" em
   * silêncio. A composição do app sempre a fornece.
   */
  lerDivergencias?: (pergunta: string) => Promise<DivergenciaExibida[]>;
  /**
   * A leitura do uso para a cota com hora de volta e a parada perto do fim do crédito (plano 04-30). Ausente só nos testes antigos: os
   * estados voltam com os campos neutros. A composição do app sempre a fornece.
   */
  leituraDeUso?: LeituraDeUso;
  /**
   * MEDIÇÃO (plano 04-36, ASST-13): só o arnês liga. Padrão falso: com ela ligada a `meta` traz `medicao` (ids, vereditos e contagens).
   * A composição de produção (`perguntar-do-app.ts`) NUNCA a liga; um teste varre `src` e prova que só `perguntar-de-medicao.ts` a passa.
   */
  registrarMedicao?: boolean;
};

export type PedidoDePergunta = { estudanteId: string; pergunta: string };

/**
 * O que a MEDIÇÃO (arnês, plano 04-36) lê do pedido, só por ids e números: os trechos recuperados e o veredito de cada afirmação que
 * chegou ao validador. Nunca texto de pergunta, de afirmação nem de trecho. Só existe quando `registrarMedicao` está ligada.
 */
export type MedicaoDoPedido = {
  recuperados: {
    n: number;
    paragrafoId: string;
    fonteSlug: string;
    tipo: TrechoRecuperado["tipo"];
  }[];
  afirmacoes: { veredito: Veredito }[];
};

export type SaidaDoOrquestrador = {
  resposta: RespostaDoAssistente;
  meta: MetaDoPedido & { medicao?: MedicaoDoPedido };
};

export function fabricarPerguntar(deps: DependenciasDoOrquestrador) {
  const gerarFronteira = deps.gerarFronteira ?? (() => gerarFronteiraPadrao());
  const agora = deps.agora ?? (() => new Date());
  const limiarDeSimilaridade =
    deps.limiarDeSimilaridade === undefined ? LIMIAR_DE_SIMILARIDADE : deps.limiarDeSimilaridade;
  // Erro de configuração é falha alta: NaN ou negativo nunca viram "camada desligada" em silêncio.
  if (
    limiarDeSimilaridade !== null &&
    !(Number.isFinite(limiarDeSimilaridade) && limiarDeSimilaridade >= 0)
  ) {
    throw new Error(
      "limiar de similaridade invalido: precisa ser null ou numero finito nao negativo",
    );
  }

  // Antes da recuperação (crise, consentimento) nenhum braço rodou: a meta leva os campos neutros. Depois dela, o que ela declarou.
  const saidaBase = (
    resposta: RespostaDoAssistente,
    motor: string | null,
    recuperacao?: Pick<RecuperacaoDoOrquestrador, "bracosUsados" | "vetorIndisponivel">,
  ): SaidaDoOrquestrador => ({
    resposta,
    meta: {
      motor,
      versaoInstrucoes: deps.versaoInstrucoes,
      bracosUsados: recuperacao ? [...recuperacao.bracosUsados] : [],
      vetorIndisponivel: recuperacao?.vetorIndisponivel ?? false,
    },
  });

  const INDISPONIVEL_SEM_HORA: RespostaDoAssistente = {
    estado: "indisponivel",
    motivo: "motor",
    voltaEm: null,
  };
  const leitura = deps.leituraDeUso;

  /** O estado `credito_perto_do_fim`: do dia volta nas próximas 00:00 UTC; do mês não volta amanhã (`null`). */
  const respostaDeCredito = (doDia: boolean): RespostaDoAssistente => ({
    estado: "indisponivel",
    motivo: "credito_perto_do_fim",
    voltaEm: doDia ? (proximaMeiaNoiteUtc(agora())?.toISOString() ?? null) : null,
  });

  /** `cota_do_estudante` com o que o livro leu. Número ilegível lança (vira `indisponivel`): nunca um contador inventado. */
  const cotaEsgotada = (limite: number, usadas: number): RespostaDoAssistente => {
    if (!Number.isSafeInteger(limite) || limite < 0 || !Number.isSafeInteger(usadas) || usadas < 0)
      throw new Error("uso ou limite da cota ilegível");
    return {
      estado: "cota_do_estudante",
      usadas,
      limite,
      voltaEm: proximoDiaDeSaoPaulo(agora()).toISOString(),
    };
  };

  /**
   * O disjuntor que segura o provedor AGORA, ou `null`. Aberto até as 00:00 UTC (a Cloudflare com a cota diária esgotada, 3036; a
   * tolerância é de um minuto) é `cota_do_provedor`, com a volta nesse instante (21:00 em Brasília); aberto por outra causa é `motor`, com
   * a volta do `aberto_ate`. Meio aberto (uma sonda em curso) é `motor` sem hora. Prazo vencido não segura: a sonda pode passar.
   */
  const respostaDoDisjuntor = (
    d: Pick<EstadoDoDisjuntor, "estado" | "abertoAte">,
    agoraMs: number,
  ): RespostaDoAssistente | null => {
    if (d.estado === "fechado") return null;
    const ate = d.abertoAte === null ? Number.NaN : Date.parse(d.abertoAte);
    if (!(ate > agoraMs)) return null;
    if (d.estado === "meio_aberto") return INDISPONIVEL_SEM_HORA;
    const distanciaDaMeiaNoite = Math.abs(ate - Math.round(ate / DIA_MS) * DIA_MS);
    return {
      estado: "indisponivel",
      motivo: distanciaDaMeiaNoite <= UM_MINUTO_MS ? "cota_do_provedor" : "motor",
      voltaEm: d.abertoAte,
    };
  };

  /**
   * Os quatro estados do roteador que não são `ok`, no vocabulário do contrato. Com `leituraDeUso`, `cota_do_estudante` traz o uso e o
   * limite lidos do livro e `indisponivel` consulta o disjuntor para o motivo e a hora de volta; falha de leitura é `indisponivel`.
   */
  async function estadoSemTexto(
    estado: Exclude<Resposta["estado"], "ok">,
    estudanteId: string,
    credito?: "dia" | "mes",
  ): Promise<RespostaDoAssistente> {
    switch (estado) {
      case "desligado":
        return { estado: "desligado" };
      case "ocupado":
        return { estado: "ocupado" };
      case "cota_do_estudante":
        if (leitura === undefined) {
          return {
            estado: "cota_do_estudante",
            usadas: 0,
            limite: 0,
            voltaEm: proximoDiaDeSaoPaulo(agora()).toISOString(),
          };
        }
        try {
          const config = await leitura.lerConfiguracao();
          return cotaEsgotada(
            config.cotaDiariaEstudante,
            await leitura.lerUsoDoEstudante(estudanteId),
          );
        } catch {
          return INDISPONIVEL_SEM_HORA;
        }
      case "indisponivel":
        // A reserva atômica recusou pela parada de 90%: o MESMO estado que o pré-controle devolve (nunca `cota_do_provedor` nem `motor`).
        if (credito !== undefined) return respostaDeCredito(credito === "dia");
        if (leitura === undefined) return INDISPONIVEL_SEM_HORA;
        try {
          for (const id of deps.motores) {
            const segura = respostaDoDisjuntor(
              await leitura.estadoDoDisjuntor(id),
              agora().getTime(),
            );
            if (segura !== null) return segura;
          }
        } catch {
          // Sem ler o disjuntor, o motivo é o genérico: já é `indisponivel`, nunca sucesso.
        }
        return INDISPONIVEL_SEM_HORA;
      default:
        return exaustivo(estado);
    }
  }

  /**
   * ANTES de recuperar e de gastar qualquer coisa (plano 04-30): interruptor, cota do dia do Estudante, disjuntor e crédito perto do fim,
   * só por leitura. `null` = pode seguir (o roteador ainda decide, atomicamente). Com mais de um motor, só barra se NENHUM serve. Falha de
   * leitura de qualquer coisa barra com `indisponivel`: na dúvida, nega (D-26).
   */
  async function barrarAntesDeGastar(estudanteId: string): Promise<RespostaDoAssistente | null> {
    if (leitura === undefined) return null;
    try {
      const config = await leitura.lerConfiguracao();
      if (config.ligado !== true) return { estado: "desligado" };
      const usadas = await leitura.lerUsoDoEstudante(estudanteId);
      const cota = config.cotaDiariaEstudante;
      if (
        !Number.isSafeInteger(cota) ||
        cota <= 0 ||
        !Number.isSafeInteger(usadas) ||
        usadas >= cota
      )
        return cotaEsgotada(cota, usadas);
      const instante = agora();
      // A estimativa é a de um pedido cheio (entrada no teto do prompt): o aviso é para o lado do custo. Estimador que lança é erro de
      // configuração e falha ALTO (o mesmo `ErroDoAssistente` de antes), nunca vira `indisponivel` em silêncio.
      let estimativa: number;
      try {
        estimativa = deps.estimar({
          caracteresDeEntrada: MAX_CARACTERES_NO_PEDIDO_DO_PROMPT,
          maxTokens: MAX_TOKENS_DA_RESPOSTA,
        });
      } catch {
        throw new ErroDoAssistente("mensagens");
      }
      let primeiro: RespostaDoAssistente | null = null;
      for (const id of deps.motores) {
        const doDisjuntor = respostaDoDisjuntor(
          await leitura.estadoDoDisjuntor(id),
          instante.getTime(),
        );
        let barra: RespostaDoAssistente | null = doDisjuntor;
        if (barra === null) {
          const provedor = await leitura.lerProvedor(id);
          const decisao = decidirCredito({
            usadoDia: await leitura.lerUsoDaJanela({
              provedor: id,
              dimensao: "unidades",
              janela: "dia",
            }),
            limiteDia: provedor === null ? null : provedor.limiteUnidadesDia,
            usadoMes: await leitura.lerUsoDaJanela({
              provedor: id,
              dimensao: "unidades",
              janela: "mes",
            }),
            creditoMes: config.creditoMensalUnidades,
            estimativa,
            agora: instante,
          });
          if (decisao.estado === "perto_do_fim") {
            barra = {
              estado: "indisponivel",
              motivo: "credito_perto_do_fim",
              voltaEm: decisao.voltaEm === null ? null : decisao.voltaEm.toISOString(),
            };
          }
        }
        if (barra === null) return null;
        primeiro ??= barra;
      }
      return primeiro;
    } catch (erro) {
      if (erro instanceof ErroDoAssistente) throw erro;
      return INDISPONIVEL_SEM_HORA;
    }
  }

  return async function perguntar(pedido: PedidoDePergunta): Promise<SaidaDoOrquestrador> {
    const pergunta = typeof pedido?.pergunta === "string" ? pedido.pergunta.trim() : "";
    if (pergunta === "") throw new PerguntaInvalidaError();

    // A medição (plano 04-36): só ids, vereditos e contagens, acumulados ao longo do pedido e anexados à `meta` de QUALQUER saída.
    const medicao: MedicaoDoPedido | undefined =
      deps.registrarMedicao === true ? { recuperados: [], afirmacoes: [] } : undefined;
    const saida = (...argumentos: Parameters<typeof saidaBase>): SaidaDoOrquestrador => {
      const base = saidaBase(...argumentos);
      return medicao === undefined ? base : { ...base, meta: { ...base.meta, medicao } };
    };

    // (1) A crise vem ANTES de tudo, inclusive do limite de tamanho: nada abaixo roda se ela acusar.
    const crise = deps.detectarCrise(pergunta);
    if (crise.crise) return saida({ estado: "crise", classe: crise.classe }, null);

    // (2) Tamanho.
    if (pergunta.length > MAX_CARACTERES_DA_PERGUNTA) throw new PerguntaInvalidaError();

    const { estudanteId } = pedido;

    // (3) Os consentimentos, DEPOIS da crise e ANTES de recuperação, cota, livro e provedor. Falha ao consultar fecha (nada sai): só `true`
    // libera. O erro do banco pode carregar o id e a consulta, nunca a pergunta; ainda assim vira erro de texto fixo, só com a etapa.
    let daPlataforma = false;
    let doAssistente = false;
    try {
      daPlataforma = (await deps.consentimentoDaPlataforma(estudanteId)) === true;
      if (daPlataforma) doAssistente = (await deps.consentimentoVigente(estudanteId)) === true;
    } catch {
      throw new ErroDoAssistente("consentimento");
    }
    if (!daPlataforma) throw new ConsentimentoDaPlataformaPendenteError();
    if (!doAssistente) {
      return saida({ estado: "consentimento", versao: deps.versaoDoConsentimento }, null);
    }

    // (3b) Cota, disjuntor e crédito, só por leitura, ANTES de a recuperação e o roteador gastarem qualquer coisa (plano 04-30).
    const barrado = await barrarAntesDeGastar(estudanteId);
    if (barrado !== null) return saida(barrado, null);

    let etapa: EtapaDoErro = "recuperacao";
    const pessoalPorHeuristica = ehPerguntaPessoal(pergunta);

    /** O desfecho `pessoal`: o que o validador aceitou, as Divergências autoradas e nada gerado pelo modelo. */
    const desfechoPessoal = async (
      afirmacoes: AfirmacaoExibida[],
      descartadas: number,
      motor: string | null,
      recuperacao: Pick<RecuperacaoDoOrquestrador, "bracosUsados" | "vetorIndisponivel">,
    ): Promise<SaidaDoOrquestrador> => {
      if (deps.lerDivergencias === undefined) throw new Error("lerDivergencias ausente");
      const divergencias = await deps.lerDivergencias(pergunta);
      return saida(
        {
          estado: "pessoal",
          afirmacoes,
          descartadas,
          divergencias,
          semLeituraConfessional: divergencias.length === 0,
        },
        motor,
        recuperacao,
      );
    };
    try {
      // (4) Recuperação.
      const consulta = deps.expandir(pergunta);
      const recuperacao = await deps.recuperar({
        estudanteId,
        pergunta,
        consultaPt: consulta.consultaPt,
        consultaEn: consulta.consultaEn,
        limite: LIMITE_DE_TRECHOS_RECUPERADOS,
      });
      const { trechos: recuperados } = recuperacao;
      if (medicao !== undefined)
        medicao.recuperados = recuperados.map((t) => ({
          n: t.n,
          paragrafoId: t.paragrafoId,
          fonteSlug: t.fonteSlug,
          tipo: t.tipo,
        }));
      if (recuperados.length === 0 && recuperacao.bloqueio !== undefined) {
        return saida(await estadoSemTexto(recuperacao.bloqueio, estudanteId), null, recuperacao);
      }
      if (recuperados.length === 0) {
        if (pessoalPorHeuristica) return await desfechoPessoal([], 0, null, recuperacao);
        return saida({ estado: "sem_fonte", descartadas: 0 }, null, recuperacao);
      }

      // (4b) Camada 1: pré-filtro por similaridade. Só poupa a geração; nunca o único portão (ver o cabeçalho).
      if (
        limiarDeSimilaridade !== null &&
        recuperacao.melhorDistancia !== null &&
        recuperacao.melhorDistancia > limiarDeSimilaridade
      ) {
        if (pessoalPorHeuristica) return await desfechoPessoal([], 0, null, recuperacao);
        return saida({ estado: "sem_fonte", descartadas: 0 }, null, recuperacao);
      }

      // (5) A lista única de trechos: o que o modelo vê é o que o validador recebe.
      etapa = "mensagens";
      const fronteira = gerarFronteira();
      const trechos = trechosSemFronteira(recuperados, fronteira);
      if (trechos.length === 0) {
        if (pessoalPorHeuristica) return await desfechoPessoal([], 0, null, recuperacao);
        return saida({ estado: "sem_fonte", descartadas: 0 }, null, recuperacao);
      }
      const mensagens = montarMensagens({ pergunta, trechos, fronteira });
      const unidadesEstimadas = deps.estimar({
        caracteresDeEntrada: mensagens.reduce((soma, m) => soma + m.conteudo.length, 0),
        maxTokens: MAX_TOKENS_DA_RESPOSTA,
      });

      // (6) Roteador.
      etapa = "roteador";
      const dadoPeloRoteador = await deps.responder({
        estudanteId,
        mensagens,
        motores: deps.motores,
        portas: deps.portas,
        unidadesEstimadas,
        maxTokens: MAX_TOKENS_DA_RESPOSTA,
        semCotaDoEstudante: recuperacao.cotaDoEstudanteConsumida === true,
      });
      if (dadoPeloRoteador.estado !== "ok")
        return saida(
          await estadoSemTexto(
            dadoPeloRoteador.estado,
            estudanteId,
            dadoPeloRoteador.estado === "indisponivel" ? dadoPeloRoteador.credito : undefined,
          ),
          null,
          recuperacao,
        );
      const { motor, texto, uso } = dadoPeloRoteador;

      // (7) Analisador estrito. O roteador não expõe o motivo de parada: `uso.saida` no teto de `maxTokens` é o sinal de corte, e a
      // última linha, possivelmente cortada, é descartada pelo analisador.
      etapa = "validacao";
      const truncado = uso.saida !== null && uso.saida >= MAX_TOKENS_DA_RESPOSTA;
      const analise = analisar(texto, { truncado });
      if (analise.tipo === "recusa") {
        if (pessoalPorHeuristica) return await desfechoPessoal([], 0, motor, recuperacao);
        return saida({ estado: "sem_fonte", descartadas: 0 }, motor, recuperacao);
      }

      // (8) Cada afirmação sozinha: léxico, depois o verificador semântico.
      const paraOValidador = paraTrechosDoValidador(trechos);
      const porN = new Map(trechos.map((t) => [t.n, t] as const));
      const verificador = deps.criarVerificador(estudanteId);
      const afirmacoes: AfirmacaoExibida[] = [];
      let descartadas = analise.descartadas;
      const modoPessoal = pessoalPorHeuristica || analise.modo === "pessoal";
      // Modo pessoal (decisão do dono, 07/12/2026): o texto do modelo NUNCA vai à tela. A afirmação serve só para ESCOLHER quais trechos do
      // banco exibir, e só vale se o validador aceitou (citação literal presente no trecho e sustentada); o que se mostra é a Citação do
      // banco, uma por trecho e sem repetir, sob o rótulo fixo do aplicativo.
      const trechosDoModoPessoal = new Map<number, TrechoRecuperado>();
      for (const afirmacao of analise.afirmacoes) {
        const veredito = await validarComSemantico(
          afirmacao,
          paraOValidador,
          deps.limiar,
          verificador,
        );
        if (medicao !== undefined) medicao.afirmacoes.push({ veredito });
        if (!veredito.aceita) {
          descartadas += 1;
          continue;
        }
        if (modoPessoal) {
          for (const n of veredito.trechosUsados) {
            const t = porN.get(n);
            if (t === undefined) throw new ErroDeCitacaoExibida();
            trechosDoModoPessoal.set(n, t);
          }
        } else afirmacoes.push(afirmacaoExibida(afirmacao, veredito, porN));
      }
      if (modoPessoal) {
        for (const t of trechosDoModoPessoal.values())
          afirmacoes.push({ texto: PESSOAL.rotuloDoTrecho, citacoes: [citacaoDoTrecho(t)] });
      }

      // (9) Pessoal (heurística ou rótulo): nunca `sem_fonte`, mesmo com zero afirmações aceitas.
      if (modoPessoal) {
        return await desfechoPessoal(afirmacoes, descartadas, motor, recuperacao);
      }
      // Nenhuma sobreviveu: sem fonte, com a contagem.
      if (afirmacoes.length === 0)
        return saida({ estado: "sem_fonte", descartadas }, motor, recuperacao);
      return saida({ estado: "resposta", afirmacoes, descartadas }, motor, recuperacao);
    } catch {
      // O erro pode carregar a pergunta ou texto do modelo: descarta sem ler; só a etapa (conjunto fechado) sobra.
      throw new ErroDoAssistente(etapa);
    }
  };
}
