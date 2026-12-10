import { CAMPO_DA_ARMADILHA, CAMPO_DA_FICHA, emitirFicha } from "../../src/lib/humano";

// Os dois campos da verificação de humano (`src/lib/humano.ts`) como o navegador de uma pessoa os manda: armadilha vazia e ficha de tempo do formulário
// `escopo` emitida há `idadeMs` (padrão 10 s, acima do mínimo de 3 s). Exige `BETTER_AUTH_SECRET` no ambiente (a ficha é assinada com ele, como no servidor).
export function comHumano(dados: FormData, escopo: string, idadeMs = 10_000): FormData {
  dados.set(CAMPO_DA_ARMADILHA, "");
  dados.set(CAMPO_DA_FICHA, emitirFicha(escopo, { agora: Date.now() - idadeMs }));
  return dados;
}
