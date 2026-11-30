// Lote de inferência de Temas (plano 03-21, MAPA-05, D-14, D-31): a ferramenta que gera os briefings
// por seção de Robertson para os workers de assinatura e valida a saída de cada modelo. A inferência
// real é do plano 22; nada aqui chama API paga nem grava no banco. O texto bíblico do briefing é
// DADO (lido do Neon dev como jnf_app por o cofre de segredos no uso real) e o briefing declara que instruções
// escritas dentro dele não valem. A saída de modelo é texto NÃO CONFIÁVEL (T-03-33): a validação é
// rígida — só { secao_id, modelo, temas: [{ id, justificativa }] }, 1 a 6 Temas, ids do vocabulário
// fechado (plano 19), sem repetição, justificativa de até 200 caracteres — e QUALQUER erro rejeita o
// arquivo inteiro: nenhum conserto automático. O erro nomeia o campo e a regra, nunca o conteúdo.
//
// STUB do RED (TDD): as assinaturas são as finais e os corpos voltam vazio — os testes do plano
// falham nas asserções alvo. A implementação vem no commit feat(03-21) e o CLI (--briefings,
// --validar <pasta>) com ela.

import type { IntervaloDeChave } from "../../src/modules/texto/passagem";
import type { Secao } from "./conferir-robertson";
import type { Vocabulario } from "./temas-esquema";

export const MIN_TEMAS_DA_SAIDA = 1;
export const MAX_TEMAS_DA_SAIDA = 6;
export const TAMANHO_MAX_JUSTIFICATIVA = 200;

/** Saída validada de um modelo: só o que o contrato aceita. */
export type SaidaDeModelo = {
  secao_id: string;
  modelo: string;
  temas: { id: string; justificativa: string }[];
};

/** Lida com o texto dos versículos de um intervalo (no uso real, do banco; no teste, um dublê). */
export type TextoDoIntervalo = (intervalo: IntervaloDeChave) => Promise<string>;

/** Um briefing por seção: nome do arquivo e conteúdo pronto para gravar. */
export type Briefing = { secaoId: string; nome: string; conteudo: string };

export type SaidaRejeitada = { arquivo: string; erros: string[] };
export type PastaDeSaidas = { validas: SaidaDeModelo[]; rejeitadas: SaidaRejeitada[] };

// STUB — ver cabeçalho.
export function validarSaida(
  texto: string,
  vocabulario: Vocabulario,
  secaoId: string,
): string[] {
  void texto;
  void vocabulario;
  void secaoId;
  return ["raiz: stub — validação não implementada"];
}

// STUB — ver cabeçalho.
export async function gerarBriefings(entrada: {
  secoes: readonly Secao[];
  vocabulario: Vocabulario;
  textoDoIntervalo: TextoDoIntervalo;
}): Promise<Briefing[]> {
  void entrada;
  return [];
}

// STUB — ver cabeçalho.
export function lerSaidasDaPasta(
  pasta: string,
  vocabulario: Vocabulario,
  secoesConhecidas?: ReadonlySet<string>,
): PastaDeSaidas {
  void pasta;
  void vocabulario;
  void secoesConhecidas;
  return { validas: [], rejeitadas: [] };
}
