// Adaptador SIMULADO em processo da porta de provedor (plano 03-54, T3.1, ASST-11, D-24):
// comportamento programável e contador de chamadas para os testes do livro de cota (03-57), do
// disjuntor e do roteador (03-59). Nunca toca a rede: `gerar` só consome a fila de respostas.
//
// Regras de segurança (D-01, `credential-isolation`): nenhum importador fora de `src/modules/assistente`
// e dos testes; nada aqui lê `process.env` nem `src/lib/env.ts`; nenhuma chave, nunca.

import type {
  ClasseDeErro,
  ErroDaPorta,
  PedidoGerar,
  PortaDeProvedor,
  RespostaGerada,
  Resultado,
  UsoRelatado,
} from "./porta";

// Resposta pronta da fila: sucesso com texto e uso, ou erro de uma classe (com os opcionais de ErroDaPorta).
export type RespostaProgramada =
  | { ok: true; texto: string; uso: UsoRelatado }
  | { ok: false; classe: ClasseDeErro; http?: number; retryAposMs?: number };

export type Simulado = PortaDeProvedor & {
  /** Quantas vezes `gerar` foi chamado, inclusive as que erraram ou esgotaram a fila. */
  chamadas(): number;
};

export function criarSimulado(config: { id: string; respostas: RespostaProgramada[] }): Simulado {
  const fila: RespostaProgramada[] = [...config.respostas];
  let totalDeChamadas = 0;
  return {
    id: config.id,
    async gerar(_pedido: PedidoGerar): Promise<Resultado<RespostaGerada>> {
      totalDeChamadas += 1;
      const resposta = fila.shift();
      // sem resposta restante: indisponivel — o simulado nunca inventa texto
      if (resposta === undefined) return { ok: false, erro: { classe: "indisponivel" } };
      if (!resposta.ok) {
        const erro: ErroDaPorta = { classe: resposta.classe };
        if (resposta.http !== undefined) erro.http = resposta.http;
        if (resposta.retryAposMs !== undefined) erro.retryAposMs = resposta.retryAposMs;
        return { ok: false, erro };
      }
      return {
        ok: true,
        valor: {
          texto: resposta.texto,
          fim: "stop",
          uso: resposta.uso,
          // o simulado não tem modelo de verdade: o id do motor é o nome relatado
          modelo: config.id,
        },
      };
    },
    chamadas: () => totalDeChamadas,
  };
}
