import { randomUUID } from "node:crypto";
import { z } from "zod";
import { tetoDeReserva } from "./credito";
import {
  type fabricarDisjuntor,
  PRAZO_DA_SONDA_SEGUNDOS,
  podeChamar,
  registrarFalha,
  registrarSucesso,
} from "./disjuntor";
import { idDeProvedor } from "./id-de-provedor";
import {
  adquirirSlot,
  ajustarUnidades,
  consumirComJanela,
  consumirDoEstudante,
  type fabricarLivroDeCota,
  lerConfiguracao,
  lerProvedor,
  liberarSlot,
  type Provedor,
} from "./livro-de-cota";
import type {
  ClasseDeErro,
  PapelDaMensagem,
  PortaDeProvedor,
  RespostaGerada,
  Resultado,
  UsoRelatado,
} from "./porta";

// Roteador do Assistente (plano 03-59, T3.3, ASST-11, D-26, D-31, D-37): a orquestração do controle de custo. Para um pedido de um
// Estudante ele passa, NESTA ordem, por: interruptor, cota diária do Estudante e, para cada motor da lista, limites do provedor,
// disjuntor, pedidos por minuto e por dia e unidades estimadas por dia, trava de concorrência, UMA chamada e o ajuste de unidades.
//
// Responde só um de CINCO estados fechados e nunca devolve erro cru nem texto do provedor além da resposta que ele deu:
//   ok                 serviu: texto, motor e uso
//   desligado          o interruptor está desligado
//   cota_do_estudante  a cota diária do Estudante acabou (o valor inicial 0 também)
//   ocupado            nenhum motor chamou e algum só foi pulado por falta de slot ("tente em instantes")
//   indisponivel       nenhum motor serviu ("Assistente indisponível agora")
//
// A opção `semCotaDoEstudante` (plano 04-07, AD-13) pula SÓ o passo da cota do Estudante e existe apenas para a sub-chamada de
// verificação semântica do MESMO pedido do Estudante, que já gastou a sua unidade (sem ela, cada pergunta queimaria 5 da cota). Todo o
// resto, na mesma ordem, continua valendo para ela. A Server Action e a tela nunca recebem essa opção do cliente.
//
// Tudo é fechado por padrão: interruptor desligado, cota 0, provedor inativo ou com limite nulo (que vale 0) NÃO fazem chamada alguma.
// Não há laço: no máximo UMA chamada por motor e no máximo dois motores por pedido. `pedido_invalido` é erro nosso e encerra o pedido
// sem tentar o próximo motor. A lista de motores é ordenada e genérica porque a PORTA é genérica (D-24); a configuração de produção
// tem um motor só e sem reserva (D-37).
//
// O módulo não conhece provedor concreto: recebe as portas já montadas (o simulado nos testes). Não lê variável de ambiente, não
// escreve em saída alguma, não guarda pergunta nem resposta e nenhuma rota o importa (D-01). Falha de infraestrutura ANTES da chamada
// (banco fora do ar) pula o motor, nunca chama às cegas; falha de contabilidade DEPOIS da chamada não perde a resposta que já saiu
// (a estimativa já foi gasta, então o erro só pode sobrar para o lado do custo).
//
// `unidadesEstimadas` é a RESERVA: o chamador a deriva do tamanho da entrada e de `maxTokens`, e ela é consumida do dia ANTES da chamada.
// O uso real que o provedor relata corrige o dia para cima ou para baixo, porque é o gasto que de fato ocorreu: esconder um excedente
// subnotificaria o provedor, e o próximo pedido já enxerga o dia gasto (um excedente derruba os pedidos seguintes, nunca é apagado).
// A porta DEVE honrar o `AbortSignal`; o roteador responde no prazo mesmo se ela não honrar, mas então o slot continua ocupado até a
// chamada terminar de verdade (ou até o TTL do slot) e o uso real que chegar tarde ainda é conciliado. A chamada da SONDA sai só se a
// sonda ainda está viva e termina antes de ela perder o prazo (60 s desde a concessão, menos a margem de 5 s).
//
// ADIADO: devolver a cota do Estudante e o consumo do provedor quando o pedido termina sem resposta (`ocupado`, `indisponivel`).
// RAZÃO:  3 dependência — o livro de cota (plano 57) só soma, não tem operação de devolução, e criá-la muda o contrato dele.
// ONDE:   plano 03-72 (pendências para a Fase 4); o erro aqui é para o lado conservador (gasta a cota, nunca a deixa passar).

export const ESTADOS = ["ok", "desligado", "cota_do_estudante", "ocupado", "indisponivel"] as const;
export type EstadoDaResposta = (typeof ESTADOS)[number];

export type Resposta =
  | { estado: "ok"; texto: string; motor: string; uso: UsoRelatado }
  | { estado: "desligado" | "cota_do_estudante" | "ocupado" }
  /**
   * `credito`: a reserva atômica recusou porque o pedido passaria da parada de 90% (plano 04-30, `tetoDeReserva`), do dia ou do mês. É o
   * mesmo estado que o pré-controle do orquestrador devolve (`credito_perto_do_fim`); ausente é indisponibilidade genérica.
   */
  | { estado: "indisponivel"; credito?: "dia" | "mes" };

export const MAXIMO_DE_MOTORES_POR_PEDIDO = 2;
export const MAX_TOKENS_PADRAO = 512;
export const TEMPERATURA_PADRAO = 0.2;
export const TIMEOUT_PADRAO_MS = 30_000;
/** A chamada tem de acabar antes de a sonda perder o prazo (`PRAZO_DA_SONDA_SEGUNDOS`): sobra uma margem de 5 s. */
export const TIMEOUT_MAXIMO_MS = PRAZO_DA_SONDA_SEGUNDOS * 1_000 - 5_000;
const TIMEOUT_MINIMO_MS = 1_000;
const SOBRA_DO_SLOT_SEGUNDOS = 15;
const INT4_MAX = 2_147_483_647;

export type PedidoDoRoteador = {
  estudanteId: string;
  mensagens: readonly { papel: PapelDaMensagem; conteudo: string }[];
  /** Ids dos provedores em ordem de preferência (no máximo 2); cada id tem de estar em `portas`. */
  motores: readonly string[];
  portas: Readonly<Record<string, PortaDeProvedor>>;
  /** Unidades que o pedido gasta ANTES da chamada; o uso real do provedor corrige depois. */
  unidadesEstimadas: number;
  maxTokens?: number;
  temperatura?: number;
  /** Prazo da chamada, entre 1 s e `TIMEOUT_MAXIMO_MS` (abaixo do prazo da sonda do disjuntor). */
  timeoutMs?: number;
  /**
   * Pula SÓ o passo da cota diária do Estudante (AD-13, plano 04-07); interruptor, limites do provedor, disjuntor, minuto, dia,
   * unidades, mês e slot seguem iguais. Existe apenas para a sub-chamada de verificação do MESMO pedido do Estudante, que já gastou a
   * sua unidade. Padrão falso; a Server Action e a tela NUNCA a recebem do cliente.
   */
  semCotaDoEstudante?: boolean;
  /**
   * Chamado UMA vez, logo depois de o roteador gastar de fato a unidade da cota diária do Estudante (e só então: nunca com a cota
   * esgotada, o interruptor desligado ou `semCotaDoEstudante`). É o dado do consumo efetivo: o livro não devolve a unidade, então o
   * chamador que faz mais de uma chamada pelo MESMO pedido (embeddings e chat) o usa para não cobrar de novo, em qualquer desfecho
   * (`ok`, falha, rejeição, ocupado). Lido do pedido bruto, fora do esquema; uma exceção dele nunca altera o resultado.
   */
  aoConsumirCotaDoEstudante?: () => void;
};

type Livro = Pick<
  ReturnType<typeof fabricarLivroDeCota>,
  | "lerConfiguracao"
  | "lerProvedor"
  | "consumirDoEstudante"
  | "consumirComJanela"
  | "adquirirSlot"
  | "liberarSlot"
  | "ajustarUnidades"
>;
type Disjuntor = Pick<
  ReturnType<typeof fabricarDisjuntor>,
  "podeChamar" | "registrarFalha" | "registrarSucesso"
>;

const textoDoProvedor = idDeProvedor();
/**
 * Limites ESTRUTURAIS da pergunta (revisão cruzada da Fase 3, plano 03-69): mensagem vazia ou só de espaço e texto gigante nunca chegam ao
 * provedor, que cobra por token; é erro do chamador (lança antes de gastar qualquer coisa). A recusa por CONTEÚDO (injeção de instrução,
 * pedido de crise ou de saúde, pergunta fora do tema) NÃO está aqui: depende do texto de crise e do consentimento do dono e de recuperação
 * semântica (embeddings), registrados para a Fase 4.
 * ADIADO: recusa por conteúdo da pergunta (injeção, crise/saúde, fora do tema).
 * RAZÃO:  2 informação ausente (o texto de crise e o consentimento são do dono) e 3 dependência (recusa por embeddings, D-37) — 03-67 mediu que a busca vazia não basta.
 * ONDE:   PENDENCIAS-ORQUESTRADOR.md (Para o dono) e plano 03-72.
 */
export const MAX_MENSAGENS = 20;
export const MAX_CARACTERES_POR_MENSAGEM = 8_000;
export const MAX_CARACTERES_NO_PEDIDO = 32_000;

const entrada = z
  .object({
    estudanteId: z.uuid(),
    mensagens: z
      .array(
        z.object({
          papel: z.enum(["system", "user", "assistant"]),
          conteudo: z
            .string()
            .max(MAX_CARACTERES_POR_MENSAGEM)
            .refine((t) => t.trim().length > 0),
        }),
      )
      .min(1)
      .max(MAX_MENSAGENS),
    motores: z
      .array(textoDoProvedor)
      .max(MAXIMO_DE_MOTORES_POR_PEDIDO)
      .refine((lista) => new Set(lista).size === lista.length),
    unidadesEstimadas: z.number().int().min(1).max(INT4_MAX),
    maxTokens: z.number().int().min(1).max(INT4_MAX).default(MAX_TOKENS_PADRAO),
    temperatura: z.number().min(0).max(2).default(TEMPERATURA_PADRAO),
    timeoutMs: z
      .number()
      .int()
      .min(TIMEOUT_MINIMO_MS)
      .max(TIMEOUT_MAXIMO_MS)
      .default(TIMEOUT_PADRAO_MS),
    semCotaDoEstudante: z.boolean().default(false),
  })
  .refine(
    (p) => p.mensagens.reduce((soma, m) => soma + m.conteudo.length, 0) <= MAX_CARACTERES_NO_PEDIDO,
  );

const DESLIGADO: Resposta = { estado: "desligado" };
const SEM_COTA: Resposta = { estado: "cota_do_estudante" };
const OCUPADO: Resposta = { estado: "ocupado" };
const INDISPONIVEL: Resposta = { estado: "indisponivel" };

type Desfecho =
  | { tipo: "ok"; resposta: Extract<Resposta, { estado: "ok" }> }
  | { tipo: "pulou" }
  | { tipo: "sem_credito"; janela: "dia" | "mes" }
  | { tipo: "sem_slot" }
  | { tipo: "falhou"; pedidoInvalido: boolean };

/** O limite só vale se for inteiro seguro e positivo: nulo, zero ou negativo nunca deixa passar. */
const limiteValido = (n: number): boolean => Number.isSafeInteger(n) && n > 0;

const inteiroOuNulo = (v: unknown): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;

/** O uso real em unidades; só vale o que o PROVEDOR relatou. Estimativa ou valor ilegível não corrige nada. */
function unidadesReais(uso: UsoRelatado): number | null {
  if (uso.origem !== "provedor") return null;
  // Tokens não são unidades do livro: quem relata `unidades` (o adaptador do provedor real) decide; `null` não corrige nada.
  if (uso.unidades !== undefined) return inteiroOuNulo(uso.unidades);
  const total = inteiroOuNulo(uso.total);
  if (total !== null) return total;
  const entradaDoUso = inteiroOuNulo(uso.entrada);
  const saida = inteiroOuNulo(uso.saida);
  return entradaDoUso !== null && saida !== null ? entradaDoUso + saida : null;
}

/** Executa um passo de contabilidade que não pode perder uma resposta já dada: o erro some (nunca vai à saída). */
async function semPerder(passo: () => Promise<unknown>): Promise<void> {
  try {
    await passo();
  } catch {
    // contabilidade depois da chamada é melhor esforço; a estimativa já foi gasta
  }
}

type Chamada = {
  /** O fim REAL da chamada à porta (nunca rejeita, nunca fora do contrato): chega quando o provedor responde, mesmo depois do prazo. */
  fim: Promise<Resultado<RespostaGerada>>;
  /** O que o roteador espera: o fim da chamada ou, no prazo, o resultado `porPrazo`. */
  corrida: Promise<Resultado<RespostaGerada>>;
  /** O objeto devolvido pela corrida quando foi o PRAZO que a decidiu (comparação por identidade). */
  porPrazo: Resultado<RespostaGerada>;
};

/**
 * Inicia UMA chamada à porta com prazo próprio. A porta pode ser de terceiros: o contrato é honrar o `AbortSignal`, mas o roteador
 * não depende disso para responder no prazo (corrida com um temporizador que aborta o sinal). Uma porta que ignora o sinal continua
 * viva depois do prazo; por isso o chamador só devolve o slot quando `fim` chega (ver `tentarMotor`).
 */
function iniciarChamada(
  porta: PortaDeProvedor,
  pedido: { mensagens: PedidoDoRoteador["mensagens"]; maxTokens: number; temperatura: number },
  timeoutMs: number,
): Chamada {
  const controle = new AbortController();
  const porPrazo: Resultado<RespostaGerada> = { ok: false, erro: { classe: "timeout" } };
  const fim = (async () => porta.gerar({ ...pedido, sinal: controle.signal }))().then(
    (r): Resultado<RespostaGerada> => {
      if (r?.ok === true) {
        const valor = r.valor;
        if (typeof valor?.texto !== "string" || valor.texto === "" || !valor.uso)
          return { ok: false, erro: { classe: "resposta_invalida" } };
        return r;
      }
      return r?.ok === false && typeof r.erro?.classe === "string"
        ? r
        : { ok: false, erro: { classe: "resposta_invalida" } };
    },
    (): Resultado<RespostaGerada> => ({ ok: false, erro: { classe: "indisponivel" } }),
  );
  let temporizador: ReturnType<typeof setTimeout> | undefined;
  const prazo = new Promise<Resultado<RespostaGerada>>((resolver) => {
    temporizador = setTimeout(() => {
      controle.abort();
      resolver(porPrazo);
    }, timeoutMs);
  });
  const corrida = Promise.race([fim, prazo]).finally(() => clearTimeout(temporizador));
  return { fim, corrida, porPrazo };
}

export function fabricarRoteador(deps: {
  livro: Livro;
  disjuntor: Disjuntor;
  /** Relógio monotônico em ms só para medir o tempo desde a concessão da sonda; o relógio de verdade das janelas é o do banco. */
  agora?: () => number;
}) {
  const { livro, disjuntor } = deps;
  const agora = deps.agora ?? (() => performance.now());

  /** O provedor tem de existir, estar ativo e ter todos os limites conhecidos (nulo vale 0) e positivos. */
  function provedorPodeRodar(p: Provedor | null): p is Provedor {
    if (p === null) return false;
    return (
      p.ativo &&
      limiteValido(p.limiteRpm) &&
      limiteValido(p.limiteRpd) &&
      limiteValido(p.limiteUnidadesDia) &&
      limiteValido(p.limiteConcorrencia)
    );
  }

  async function tentarMotor(
    id: string,
    porta: PortaDeProvedor,
    pedido: z.output<typeof entrada>,
    creditoMensalUnidades: number,
  ): Promise<Desfecho> {
    const pulou: Desfecho = { tipo: "pulou" };
    // Recusa da reserva pelo teto de 90%: só é "crédito perto do fim" quando o limite é válido; limite nulo, zero ou ilegível é
    // configuração fechada (indisponível genérico, como sempre foi).
    const semCreditoOuPulou = (janela: "dia" | "mes", limite: number): Desfecho =>
      limiteValido(limite) ? { tipo: "sem_credito", janela } : pulou;

    let provedor: Provedor | null;
    try {
      provedor = await livro.lerProvedor(id);
    } catch {
      return pulou;
    }
    if (!provedorPodeRodar(provedor)) return pulou;

    let sonda: string | undefined;
    // Medido ANTES de pedir a passagem: o tempo desde a concessão da sonda nunca é subestimado.
    const desdeAPassagem = agora();
    try {
      const passagem = await disjuntor.podeChamar(id);
      if (passagem.passagem === "nao") return pulou;
      sonda = passagem.sonda ?? undefined;
    } catch {
      return pulou;
    }

    let inicioDasUnidades: string;
    let inicioDoMes: string;
    try {
      const minuto = await livro.consumirComJanela({
        provedor: id,
        dimensao: "pedidos",
        janela: "minuto",
        limite: provedor.limiteRpm,
      });
      if (minuto === null) return pulou;
      const dia = await livro.consumirComJanela({
        provedor: id,
        dimensao: "pedidos",
        janela: "dia",
        limite: provedor.limiteRpd,
      });
      if (dia === null) return pulou;
      const unidades = await livro.consumirComJanela({
        provedor: id,
        dimensao: "unidades",
        janela: "dia",
        quantidade: pedido.unidadesEstimadas,
        // A reserva atômica aplica a parada de 90% (a mesma regra do pré-controle do orquestrador), não o limite cheio.
        limite: tetoDeReserva(provedor.limiteUnidadesDia),
      });
      if (unidades === null) return semCreditoOuPulou("dia", provedor.limiteUnidadesDia);
      inicioDasUnidades = unidades.inicio;
      // O crédito MENSAL (revisão cruzada da Fase 3, plano 03-69): sem ele o gasto acumulado do mês não limitava nada. O limite é da
      // configuração, vale por provedor (a janela `mes` do livro) e crédito 0, ausente ou negativo NUNCA deixa passar (fecha, não abre).
      const mes = await livro.consumirComJanela({
        provedor: id,
        dimensao: "unidades",
        janela: "mes",
        quantidade: pedido.unidadesEstimadas,
        limite: tetoDeReserva(creditoMensalUnidades),
      });
      if (mes === null) {
        // O consumo do dia já foi gasto e a chamada não sai: devolve (a mesma janela que gastou).
        await semPerder(() =>
          livro.ajustarUnidades({
            provedor: id,
            janela: "dia",
            inicio: unidades.inicio,
            delta: -pedido.unidadesEstimadas,
          }),
        );
        return semCreditoOuPulou("mes", creditoMensalUnidades);
      }
      inicioDoMes = mes.inicio;
    } catch {
      return pulou;
    }

    const por = randomUUID();
    let slot: number | null;
    try {
      slot = await livro.adquirirSlot({
        provedor: id,
        ttlSegundos: Math.ceil(pedido.timeoutMs / 1_000) + SOBRA_DO_SLOT_SEGUNDOS,
        por,
        estudanteId: pedido.estudanteId,
      });
    } catch {
      return pulou;
    }
    if (slot === null) return { tipo: "sem_slot" };
    const n = slot;

    // A sonda vale `PRAZO_DA_SONDA_SEGUNDOS` desde a concessão e a preparação acima pode ter demorado: a chamada só sai com a sonda
    // viva e termina antes de ela perder o prazo. Passou do prazo na preparação, o motor é pulado (outra sonda pode estar viva).
    let timeoutMs = pedido.timeoutMs;
    if (sonda !== undefined) {
      const restante = Math.floor(TIMEOUT_MAXIMO_MS - (agora() - desdeAPassagem));
      if (restante < TIMEOUT_MINIMO_MS) {
        await semPerder(() => livro.liberarSlot({ provedor: id, n, por }));
        return pulou;
      }
      timeoutMs = Math.min(timeoutMs, restante);
    }

    const chamada = iniciarChamada(
      porta,
      { mensagens: pedido.mensagens, maxTokens: pedido.maxTokens, temperatura: pedido.temperatura },
      timeoutMs,
    );
    // O slot só volta quando a chamada TERMINA DE VERDADE (e se esta liberação falhar, o TTL do slot o devolve): uma porta que
    // ignora o sinal e passa do prazo continua ocupando a vaga, e a concorrência não passa do limite.
    const liberacao = chamada.fim.then(() =>
      semPerder(() => livro.liberarSlot({ provedor: id, n, por })),
    );

    /** Corrige as unidades do dia com o uso real que o provedor relatou (para cima ou para baixo: é o gasto que de fato ocorreu). */
    const conciliar = async (uso: UsoRelatado): Promise<void> => {
      const real = unidadesReais(uso);
      if (real === null || real === pedido.unidadesEstimadas) return;
      const delta = real - pedido.unidadesEstimadas;
      await semPerder(() =>
        livro.ajustarUnidades({ provedor: id, janela: "dia", inicio: inicioDasUnidades, delta }),
      );
      await semPerder(() =>
        livro.ajustarUnidades({ provedor: id, janela: "mes", inicio: inicioDoMes, delta }),
      );
    };

    const resultado = await chamada.corrida;
    if (resultado === chamada.porPrazo) {
      // Estourou o prazo e a resposta ainda pode chegar: o slot segue ocupado e, se ela vier, o gasto real é conciliado depois.
      void chamada.fim
        .then((r) => (r.ok ? conciliar(r.valor.uso) : undefined))
        .catch(() => undefined);
    } else {
      await liberacao;
    }

    if (resultado.ok) {
      const { texto, uso } = resultado.valor;
      await semPerder(() => disjuntor.registrarSucesso(id, sonda));
      await conciliar(uso);
      return {
        tipo: "ok",
        resposta: {
          estado: "ok",
          texto,
          motor: id,
          uso: {
            entrada: inteiroOuNulo(uso.entrada),
            saida: inteiroOuNulo(uso.saida),
            total: inteiroOuNulo(uso.total),
            origem: uso.origem === "provedor" ? "provedor" : "estimado",
          },
        },
      };
    }

    const classe: ClasseDeErro = resultado.erro.classe;
    const retryAposMs =
      typeof resultado.erro.retryAposMs === "number" ? resultado.erro.retryAposMs : undefined;
    await semPerder(() => disjuntor.registrarFalha(id, classe, retryAposMs, sonda));
    return { tipo: "falhou", pedidoInvalido: classe === "pedido_invalido" };
  }

  /** Responde um pedido do Estudante com UM dos cinco estados. Argumento malformado é erro do chamador e lança, sem gastar nada. */
  async function responder(bruto: PedidoDoRoteador): Promise<Resposta> {
    const lido = entrada.safeParse(bruto);
    if (!lido.success) {
      // Só os caminhos que reprovaram: nunca o valor lido (a pergunta do Estudante pode estar nele).
      const onde = [...new Set(lido.error.issues.map((i) => i.path.join(".") || "pedido"))];
      throw new Error(`pedido do roteador inválido: ${onde.join(", ")}`);
    }
    const pedido = lido.data;

    let configuracao: Awaited<ReturnType<Livro["lerConfiguracao"]>>;
    try {
      configuracao = await livro.lerConfiguracao();
    } catch {
      return INDISPONIVEL;
    }
    if (!configuracao.ligado) return DESLIGADO;
    if (pedido.motores.length === 0) return INDISPONIVEL;

    if (!pedido.semCotaDoEstudante) {
      try {
        const coube = await livro.consumirDoEstudante({
          estudanteId: pedido.estudanteId,
          cota: configuracao.cotaDiariaEstudante,
        });
        if (!coube) return SEM_COTA;
      } catch {
        return INDISPONIVEL;
      }
      try {
        bruto.aoConsumirCotaDoEstudante?.();
      } catch {
        // o aviso é só informação: a cota já foi gasta e o pedido segue
      }
    }

    let chamou = false;
    let pulouPorSlot = false;
    let semCredito: "dia" | "mes" | undefined;
    for (const id of pedido.motores) {
      const porta = Object.hasOwn(bruto.portas, id) ? bruto.portas[id] : undefined;
      if (porta === undefined) continue;
      const desfecho = await tentarMotor(id, porta, pedido, configuracao.creditoMensalUnidades);
      if (desfecho.tipo === "ok") return desfecho.resposta;
      if (desfecho.tipo === "sem_slot") pulouPorSlot = true;
      if (desfecho.tipo === "sem_credito") semCredito ??= desfecho.janela;
      if (desfecho.tipo === "falhou") {
        chamou = true;
        if (desfecho.pedidoInvalido) return INDISPONIVEL;
      }
    }
    if (!chamou && pulouPorSlot) return OCUPADO;
    if (!chamou && semCredito !== undefined) return { estado: "indisponivel", credito: semCredito };
    return INDISPONIVEL;
  }

  return { responder };
}

export const { responder } = fabricarRoteador({
  livro: {
    lerConfiguracao,
    lerProvedor,
    consumirDoEstudante,
    consumirComJanela,
    adquirirSlot,
    liberarSlot,
    ajustarUnidades,
  },
  disjuntor: { podeChamar, registrarFalha, registrarSucesso },
});
