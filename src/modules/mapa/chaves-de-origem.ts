import { CONJUNTOS, METODOS } from "@/modules/mapa/rotulos";

// Lista fechada das chaves que a carga grava em `conjunto_ou_metodo` (plano 03-36; MAPA-08, D-16;
// UI-SPEC, ponto 9): um arquivo só, importado pelos carregadores (planos 18 e 29), pelos
// componentes e pelo teste, para o texto da tela e o que a carga grava não se afastarem. Os
// rótulos NÃO se repetem aqui: vêm das constantes de rotulos.ts (o teste de uma ocorrência do
// plano 03 reprova qualquer cópia). Chave fora da lista lança erro (T-03-52): uma chave que a
// carga não conhece nunca é exibida como "extraída".

export const CHAVES_DE_ORIGEM = {
  "openbible-referencias": { origem: "extraida", rotulo: CONJUNTOS.openBible },
  theographic: { origem: "extraida", rotulo: CONJUNTOS.theographic },
  "citacao-do-estudo": { origem: "extraida", rotulo: CONJUNTOS.citacaoDoEstudo },
  "tema-dois-modelos": { origem: "inferida", rotulo: METODOS.tema },
  "robertson-1922": { origem: "inferida", rotulo: METODOS.harmonia },
  "associacao-de-palavra": { origem: "inferida", rotulo: METODOS.grupoGrego },
  "nome-traduzido": { origem: "inferida", rotulo: METODOS.nome },
} as const;

/** As chaves que a carga pode gravar em `conjunto_ou_metodo` (lista fechada). */
export type ChaveDeOrigem = keyof typeof CHAVES_DE_ORIGEM;

/** A forma da Ligação (D-16): extraída de um conjunto aberto ou proposta por um modelo. */
export type OrigemDeLigacao = (typeof CHAVES_DE_ORIGEM)[ChaveDeOrigem]["origem"];

function entradaDaChave(chave: string) {
  if (!Object.hasOwn(CHAVES_DE_ORIGEM, chave)) {
    throw new Error(`Chave de origem fora da lista fechada: ${chave}`);
  }
  return CHAVES_DE_ORIGEM[chave as ChaveDeOrigem];
}

/** O rótulo curto do UI-SPEC para a chave; chave fora da lista lança (T-03-52). */
export function rotuloDaChave(chave: string): string {
  return entradaDaChave(chave).rotulo;
}

/** A forma (extraída ou inferida) da chave; chave fora da lista lança (T-03-52). */
export function origemDaChave(chave: string): OrigemDeLigacao {
  return entradaDaChave(chave).origem;
}
