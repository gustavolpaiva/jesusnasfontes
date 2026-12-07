"use server";

import { sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { comAdmin } from "@/db/com-admin";
import { registrarErro } from "@/lib/registro";
import { redirecionaParaSegundoFator } from "@/modules/acervo/painel-fichas";
import { exigirAdmin, ROTA_SEGUNDO_FATOR } from "@/modules/identidade/sessao";
import type { CodigoDePendencia } from "./admin-estado";
import { estadoDoPainel, lerComposicaoDoApp } from "./admin-estado";

// As duas Server Actions do painel do Admin do Assistente (plano 04-31b; ASST-10, ASST-13; AD-02, AD-07; T-04-89, T-04-90, T-04-131): ligar e
// desligar. Num arquivo `'use server'` toda função exportada é uma ação: este exporta SÓ estas duas, sem parâmetro algum. Nada do navegador
// entra: nem o valor do interruptor, nem o motor, nem o modelo, nem a versão de instruções. Quem chama (formulário ou chamada forjada) não tem
// como pedir "ligar com outro motor" nem "desligar com valor verdadeiro": a ação não lê argumento.
//
// Ligar (fechado por padrão):
//   1. a guarda é a PRIMEIRA instrução: sessão de Admin com segundo fator (o mesmo caminho da fila do Mapa). Sem o segundo fator a ação devolve o
//      aviso e a rota do desafio, e nada mais acontece (nem estado lido, nem banco chamado);
//   2. as pendências são RECALCULADAS aqui, no servidor (`estadoDoPainel`); qualquer pendência, ou `podeLigar` falso, recusa. Leitura que falha é
//      recusa (INDETERMINADO nunca liga);
//   3. o triplete (motor, modelo, versão de instruções) vem da composição do servidor (`lerComposicaoDoApp`, a MESMA que o painel e o orquestrador
//      leem); a versão tem de ser um hash de 64 hexadecimais: a constante do Assistente fechado nunca é enviada;
//   4. a função do banco (`acervo.assistente_definir_interruptor`, migração 0050) é quem decide: ela prova o segundo fator DE NOVO e recusa
//      (AP001) sem aprovação do gabarito para o triplete. A recusa do banco vira recusa, nunca sucesso. Esta lista de pendências é o que o painel
//      MOSTRA; a barreira é o banco.
//
// Desligar: a guarda e a função com `ligado = false` e nada mais. Não lê estado, configuração, composição nem pendência: nada pode impedir o corte
// (AD-07). Só duas coisas o recusam, ambas de segurança: sessão sem Admin e sem segundo fator.
//
// O que volta ao navegador é texto FIXO deste arquivo e códigos fixos de pendência. Nunca texto de erro do banco, valor de configuração, token nem
// triplete. O erro registrado leva só o contexto e a classe (`registrarErro`).

export type ResultadoDoInterruptor =
  | { ok: true; ligado: boolean; mensagem: string }
  | {
      ok: false;
      motivo: "segundo-fator" | "pendencias" | "recusado" | "servidor";
      mensagem: string;
      /** Só no `segundo-fator`: para onde o botão leva. */
      rotaSegundoFator?: string;
      /** Só nas `pendencias`: os códigos fixos que o servidor recalculou. */
      pendencias?: CodigoDePendencia[];
    };

const ROTA_DO_PAINEL = "/admin/assistente";
const HASH_DE_INSTRUCOES = /^[0-9a-f]{64}$/;

const TEXTOS = {
  ligado: "O Assistente está ligado. Estudantes que aceitaram o aviso já podem fazer perguntas.",
  desligado:
    "O Assistente está desligado. A próxima pergunta de qualquer Estudante já recebe o aviso.",
  segundoFator: "O segundo fator venceu. Confirme de novo para continuar.",
  pendencias: "Ainda faltam itens para ligar. A lista acima mostra quais.",
  recusado:
    "O banco recusou ligar: não há execução aprovada do gabarito para este motor, este modelo e esta versão de instruções.",
  servidorAoLigar:
    "Não foi possível ligar agora. Confira o estado na página antes de tentar de novo.",
  servidorAoDesligar:
    "Não foi possível confirmar o desligamento agora. Tente de novo e confira o estado na página.",
} as const;

const RECUSA_DO_SEGUNDO_FATOR = {
  ok: false,
  motivo: "segundo-fator",
  mensagem: TEXTOS.segundoFator,
  rotaSegundoFator: ROTA_SEGUNDO_FATOR,
} as const satisfies ResultadoDoInterruptor;

type Guarda = { ok: true; sessaoId: string } | { ok: false };

/**
 * `exigirAdmin()` é a primeira coisa de toda ação. Quem não é Admin cai na 404 e quem não tem sessão vai à entrada (o erro sobe); o Admin cuja
 * sessão perdeu o segundo fator NÃO é redirecionado em silêncio: a ação devolve o aviso com a rota do desafio.
 */
async function guardar(): Promise<Guarda> {
  try {
    const sessao = await exigirAdmin();
    return { ok: true, sessaoId: sessao.sessao.id };
  } catch (erro) {
    if (redirecionaParaSegundoFator(erro, ROTA_SEGUNDO_FATOR)) return { ok: false };
    throw erro;
  }
}

/** O SQLSTATE do erro de banco, lido pela cadeia de `cause` (o `ErroDeBanco` sanitizado ou o do driver). Só o código importa, nunca a mensagem. */
function codigoDoBanco(erro: unknown): string | null {
  for (let atual: unknown = erro, i = 0; i < 5 && atual && typeof atual === "object"; i++) {
    const codigo = (atual as { code?: unknown }).code;
    if (typeof codigo === "string") return codigo;
    atual = (atual as { cause?: unknown }).cause;
  }
  return null;
}

function falhaDoServidor(mensagem: string): ResultadoDoInterruptor {
  return { ok: false, motivo: "servidor", mensagem };
}

/** Traduz a falha da função do banco: a classe é registrada, a mensagem do banco nunca vai além daqui. */
function recusaDoBanco(erro: unknown, aoFalhar: string): ResultadoDoInterruptor {
  const codigo = codigoDoBanco(erro);
  if (codigo === "42501") return RECUSA_DO_SEGUNDO_FATOR;
  if (codigo === "AP001") return { ok: false, motivo: "recusado", mensagem: TEXTOS.recusado };
  registrarErro("assistente-admin-interruptor", erro);
  return falhaDoServidor(aoFalhar);
}

/** O Admin liga o Assistente. Sem argumento: o triplete e o valor são do servidor. */
export async function ligarAssistente(): Promise<ResultadoDoInterruptor> {
  const guarda = await guardar();
  if (!guarda.ok) return RECUSA_DO_SEGUNDO_FATOR;

  let estado: Awaited<ReturnType<typeof estadoDoPainel>>;
  try {
    estado = await estadoDoPainel();
  } catch (erro) {
    registrarErro("assistente-admin-ligar-estado", erro);
    return falhaDoServidor(TEXTOS.servidorAoLigar);
  }
  // As duas têm de concordar: lista vazia E `podeLigar` verdadeiro.
  if (estado.podeLigar !== true || estado.pendencias.length > 0) {
    return {
      ok: false,
      motivo: "pendencias",
      mensagem: TEXTOS.pendencias,
      pendencias: [...estado.pendencias],
    };
  }

  let triplete: { motor: string; modelo: string; versao: string };
  try {
    const composicao = lerComposicaoDoApp();
    if (
      composicao === null ||
      composicao.motor.trim() === "" ||
      composicao.modelo.trim() === "" ||
      !HASH_DE_INSTRUCOES.test(composicao.versao)
    ) {
      return falhaDoServidor(TEXTOS.servidorAoLigar);
    }
    triplete = { motor: composicao.motor, modelo: composicao.modelo, versao: composicao.versao };
  } catch (erro) {
    registrarErro("assistente-admin-ligar-composicao", erro);
    return falhaDoServidor(TEXTOS.servidorAoLigar);
  }

  try {
    await comAdmin(guarda.sessaoId, (tx) =>
      tx.execute(
        sql`select acervo.assistente_definir_interruptor(${guarda.sessaoId}::uuid, true, ${triplete.motor}::text, ${triplete.modelo}::text, ${triplete.versao}::text)`,
      ),
    );
  } catch (erro) {
    return recusaDoBanco(erro, TEXTOS.servidorAoLigar);
  }
  revalidatePath(ROTA_DO_PAINEL);
  revalidatePath("/admin");
  return { ok: true, ligado: true, mensagem: TEXTOS.ligado };
}

/** O Admin desliga o Assistente. Sem argumento, sem leitura de estado: só a sessão e o valor falso. */
export async function desligarAssistente(): Promise<ResultadoDoInterruptor> {
  const guarda = await guardar();
  if (!guarda.ok) return RECUSA_DO_SEGUNDO_FATOR;
  try {
    await comAdmin(guarda.sessaoId, (tx) =>
      tx.execute(
        sql`select acervo.assistente_definir_interruptor(${guarda.sessaoId}::uuid, false)`,
      ),
    );
  } catch (erro) {
    return recusaDoBanco(erro, TEXTOS.servidorAoDesligar);
  }
  revalidatePath(ROTA_DO_PAINEL);
  revalidatePath("/admin");
  return { ok: true, ligado: false, mensagem: TEXTOS.desligado };
}
