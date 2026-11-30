"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { registrarErro } from "@/lib/registro";
import { dataCurta, redirecionaParaSegundoFator } from "@/modules/acervo/painel-fichas";
import { exigirAdmin, ROTA_SEGUNDO_FATOR } from "@/modules/identidade/sessao";
import {
  type AcaoDeRevisao,
  type AlvoNovo,
  type CodigoDeRevisao,
  type EstadoDeRevisao,
  revisarLigacaoUmaVez,
} from "./revisao";
import { FILA } from "./textos";

// As três Server Actions da fila de revisão do Mapa (MAPA-09, D-06; T-03-53 e T-03-54): confirmar, corrigir e remover uma
// Ligação inferida. No molde de `acoes-ficha.ts`: cada ação chama a guarda ANTES de qualquer outra coisa (uma Server Action é um
// endereço que qualquer pessoa pode chamar), recebe `unknown` e valida por zod estrito, e escreve só pelo módulo da revisão
// (`revisao.ts`), que chama a função do banco `acervo.mapa_revisar_ligacao`. O banco reexige o Admin com segundo fator DE NOVO
// (a guarda daqui e a do banco são independentes) e confere o hash que o navegador LEU contra a linha travada. O que volta ao
// navegador é a mensagem do contrato de copy (`FILA` em `textos.ts`), nunca texto do banco, e nada de pessoa nem de data de
// Theographic. Esquemas e helpers não são exportados: um arquivo de Server Actions só exporta ações.

const ROTA_DA_FILA = "/admin/mapa/revisao";

export type ResultadoDaAcaoDeRevisao =
  | {
      ok: true;
      estado: Exclude<EstadoDeRevisao, "nao_revisada">;
      /** A frase de sucesso do contrato, pronta para o `role="status"`. */
      mensagem: string;
      /** ISO 8601. */
      revisadoEm: string;
      /** O hash NOVO da Ligação: o próximo ato sobre ela parte dele. */
      hash: string;
    }
  | {
      ok: false;
      motivo: "segundo-fator" | "mudou" | "revisao-mais-recente" | "invalido" | "servidor";
      mensagem: string;
      /** O rótulo do botão de recuperação que o contrato manda mostrar. */
      acao: string;
      /** Só no `segundo-fator`: para onde o botão leva. */
      rotaSegundoFator?: string;
    };

type Guarda = { ok: true; sessaoId: string } | { ok: false };

/**
 * `exigirAdmin()` é a primeira coisa de toda ação. Não-Admin cai na 404 e quem não tem sessão vai à entrada, como em toda a
 * administração. O Admin cuja sessão perdeu o segundo fator NÃO é redirecionado em silêncio: a ação devolve a mensagem do
 * contrato com a ação de confirmar, e nenhum estado muda.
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

const RECUSA_DO_SEGUNDO_FATOR = {
  ok: false,
  motivo: "segundo-fator",
  mensagem: FILA.segundoFatorVencido,
  acao: FILA.segundoFatorAcao,
  rotaSegundoFator: ROTA_SEGUNDO_FATOR,
} as const satisfies ResultadoDaAcaoDeRevisao;

const RECUSA_DE_PEDIDO_INVALIDO = {
  ok: false,
  motivo: "invalido",
  mensagem: FILA.erroDeServidor,
  acao: FILA.erroDeServidorAcao,
} as const satisfies ResultadoDaAcaoDeRevisao;

// O hash que o banco calcula é um SHA-256 em hexadecimal minúsculo; o navegador não é confiável, então a forma é conferida aqui
// e o valor, no banco (com a linha travada).
const HASH = z.string().regex(/^[0-9a-f]{64}$/);
const ID = z.uuid();
// Id de Tema: a mesma forma do vocabulário fechado (letras minúsculas, números, hífen e sublinhado, até 40). Que o Tema EXISTA
// é decisão do banco, sob a trava.
const ID_DE_TEMA = z
  .string()
  .max(40)
  .regex(/^[a-z0-9_-]+$/);
// As chaves de Passagem são BBCCCVVV; os quatro evangelhos vão de Mateus 1:1 a João 21:25.
const CHAVE_DE_EVANGELHO = z.number().int().min(40_001_001).max(43_021_025);

const ALVO_DE_CORRECAO = z.union([
  z.strictObject({ b_id: ID_DE_TEMA }),
  z
    .strictObject({ b_inicio: CHAVE_DE_EVANGELHO, b_fim: CHAVE_DE_EVANGELHO })
    .refine((a) => a.b_inicio <= a.b_fim),
]);

// `acao` fixa por ação: se o navegador a mandar, só vale a da própria ação; qualquer outro campo é recusado.
const esquemaDeConfirmar = z.strictObject({
  id: ID,
  hash: HASH,
  acao: z.literal("confirmar").optional(),
});
const esquemaDeRemover = z.strictObject({
  id: ID,
  hash: HASH,
  acao: z.literal("remover").optional(),
});
const esquemaDeCorrigir = z.strictObject({
  id: ID,
  hash: HASH,
  novoAlvo: ALVO_DE_CORRECAO,
  acao: z.literal("corrigir").optional(),
});

const ESTADO_DE_CADA_ACAO: Record<AcaoDeRevisao, EstadoDeRevisao> = {
  confirmar: "confirmada",
  corrigir: "corrigida",
  remover: "removida",
};

function recusaDoCodigo(codigo: Exclude<CodigoDeRevisao, "falha">): ResultadoDaAcaoDeRevisao {
  switch (codigo) {
    case "segundo_fator":
      return RECUSA_DO_SEGUNDO_FATOR;
    case "mudou":
      return {
        ok: false,
        motivo: "mudou",
        mensagem: FILA.mudouDepoisDeAberta,
        acao: FILA.mudouDepoisDeAbertaAcao,
      };
    case "revisao_mais_recente":
      return {
        ok: false,
        motivo: "revisao-mais-recente",
        mensagem: FILA.revisaoMaisRecente,
        acao: FILA.revisaoMaisRecenteAcao,
      };
    case "invalido":
      return RECUSA_DE_PEDIDO_INVALIDO;
  }
}

const ERRO_DE_SERVIDOR: ResultadoDaAcaoDeRevisao = {
  ok: false,
  motivo: "servidor",
  mensagem: FILA.erroDeServidor,
  acao: FILA.erroDeServidorAcao,
};

/** Chama o módulo, traduz o código e a frase do contrato; só uma revisão que gravou revalida a fila. */
async function revisar(
  sessaoId: string,
  acao: AcaoDeRevisao,
  pedido: { id: string; hash: string; novoAlvo?: AlvoNovo },
): Promise<ResultadoDaAcaoDeRevisao> {
  const r = await revisarLigacaoUmaVez(sessaoId, { ...pedido, acao });
  if (!r.ok) return r.codigo === "falha" ? ERRO_DE_SERVIDOR : recusaDoCodigo(r.codigo);
  // O banco devolveu um estado que a ação pedida não produz: nada a dizer ao Admin com confiança.
  if (r.estado !== ESTADO_DE_CADA_ACAO[acao]) {
    registrarErro("mapa-revisar-ligacao-estado", new Error("estado inesperado"));
    return ERRO_DE_SERVIDOR;
  }
  revalidatePath(ROTA_DA_FILA);
  const mensagem =
    r.estado === "confirmada"
      ? FILA.sucesso.confirmada(dataCurta(r.revisadoEm))
      : r.estado === "corrigida"
        ? FILA.sucesso.corrigida(r.rotuloAnterior ?? "o alvo anterior")
        : FILA.sucesso.removida;
  return {
    ok: true,
    estado: r.estado as Exclude<EstadoDeRevisao, "nao_revisada">,
    mensagem,
    revisadoEm: r.revisadoEm.toISOString(),
    hash: r.hash,
  };
}

/** O Admin confirmou a Ligação inferida, para o hash que ele viu. */
export async function confirmarLigacaoAction(dados: unknown): Promise<ResultadoDaAcaoDeRevisao> {
  const guarda = await guardar();
  if (!guarda.ok) return RECUSA_DO_SEGUNDO_FATOR;
  const lido = esquemaDeConfirmar.safeParse(dados);
  if (!lido.success) return RECUSA_DE_PEDIDO_INVALIDO;
  return revisar(guarda.sessaoId, "confirmar", { id: lido.data.id, hash: lido.data.hash });
}

/** O Admin trocou o alvo (Tema ou Passagem) da Ligação inferida, para o hash que ele viu. */
export async function corrigirLigacaoAction(dados: unknown): Promise<ResultadoDaAcaoDeRevisao> {
  const guarda = await guardar();
  if (!guarda.ok) return RECUSA_DO_SEGUNDO_FATOR;
  const lido = esquemaDeCorrigir.safeParse(dados);
  if (!lido.success) return RECUSA_DE_PEDIDO_INVALIDO;
  return revisar(guarda.sessaoId, "corrigir", {
    id: lido.data.id,
    hash: lido.data.hash,
    novoAlvo: lido.data.novoAlvo,
  });
}

/** O Admin removeu a Ligação inferida (estado, nunca `delete`), para o hash que ele viu. */
export async function removerLigacaoAction(dados: unknown): Promise<ResultadoDaAcaoDeRevisao> {
  const guarda = await guardar();
  if (!guarda.ok) return RECUSA_DO_SEGUNDO_FATOR;
  const lido = esquemaDeRemover.safeParse(dados);
  if (!lido.success) return RECUSA_DE_PEDIDO_INVALIDO;
  return revisar(guarda.sessaoId, "remover", { id: lido.data.id, hash: lido.data.hash });
}
