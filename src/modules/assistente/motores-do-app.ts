// Composição real dos motores do Assistente por configuração (plano 04-12a, ASST-01, D-24, D-37, AD-08).
//
// `ASSISTENTE_MOTORES` (lista JSON, lida por `lerMotores`) vira o trio que o orquestrador recebe como dependência: a ordem dos
// motores, uma porta de provedor por motor e o modelo de cada um. Ausente, vazia ou `desligado`, a composição é vazia e o
// Assistente fica fechado (D-01, AD-02). Nenhuma chamada a provedor acontece aqui: a porta só fala quando `gerar` é chamada.
//
// Regras de segurança (`credential-isolation`, `provedor-sem-sandbox`):
// - a chave é referida SÓ por nome (`CLOUDFLARE_API_TOKEN`) e lida só dentro de `gerar`, pelo adaptador; este arquivo nunca
//   a lê, não a devolve, não a põe em erro nem em saída, e não escreve em log algum (quem chama registra contexto e classe);
// - o nome da variável da chave que a configuração declara tem de ser o do provedor da Fase 4: sem esta trava, um valor de
//   `ASSISTENTE_MOTORES` apontando `nomeDaVariavelDaChave` para outra variável do ambiente mandaria ESSE segredo como
//   `Authorization: Bearer` ao destino da `baseUrl`;
// - modelo sem linha em `TABELA_DE_NEURONS` FALHA ao compor (`ModeloSemPrecoError`): um motor sem preço não conta cota em
//   silêncio (plano 04-08);
// - o erro de configuração lista só o caminho do campo, nunca o valor lido (`lerMotores`).
//
// O loopback http (servidor fictício do e2e e dos testes de integração, AD-08) só é aceito quando `JNF_E2E === "1"` E
// `VERCEL_ENV` NÃO existe. Por que `VERCEL_ENV`: a Vercel a define sempre (`production`, `preview` ou `development`), em todo
// build e em toda execução; a máquina de desenvolvimento e o e2e local não. Assim, um `JNF_E2E=1` esquecido (ou plantado) no
// ambiente da Vercel não abre a porta do motor falso: a regra não depende de quem escreveu o marcador, depende de a plataforma
// de produção existir ou não. Qualquer valor de `VERCEL_ENV`, até a string vazia, fecha a porta.

import { criarAdaptadorOpenAi } from "./adaptador-openai";
import { lerMotores } from "./motores";
import { neuronsDe } from "./neurons";
import type { PortaDeProvedor } from "./porta";

// Única variável de chave do provedor real da Fase 4 (D-37: Cloudflare Workers AI, sem reserva).
const NOME_DA_VARIAVEL_DA_CHAVE_DO_PROVEDOR = "CLOUDFLARE_API_TOKEN";

export type PortasDoApp = {
  /** Ids dos motores na ORDEM da configuração (a ordem de tentativa do roteador). */
  motores: string[];
  portas: Record<string, PortaDeProvedor>;
  /** Modelo de cada motor, por id (o orquestrador estima as unidades de cota por ele). */
  modelos: Record<string, string>;
};

export function montarPortasDoApp(
  ambiente: Record<string, string | undefined> = process.env,
): PortasDoApp {
  const aceitarLoopbackHttp = ambiente.JNF_E2E === "1" && ambiente.VERCEL_ENV === undefined;
  const configuracoes = lerMotores(ambiente, { aceitarLoopbackHttp });

  const motores: string[] = [];
  const portas: Record<string, PortaDeProvedor> = {};
  const modelos: Record<string, string> = {};

  // Valida todos antes de criar qualquer porta: a composição é tudo ou nada.
  for (const config of configuracoes) {
    if (config.nomeDaVariavelDaChave !== NOME_DA_VARIAVEL_DA_CHAVE_DO_PROVEDOR) {
      throw new Error("ASSISTENTE_MOTORES inválida: nomeDaVariavelDaChave");
    }
    // Só o preço é conferido (zero tokens): lança `ModeloSemPrecoError` se o modelo não tem linha na tabela.
    neuronsDe(config.modelo, 0, 0);
  }

  for (const config of configuracoes) {
    motores.push(config.id);
    portas[config.id] = criarAdaptadorOpenAi(config, { ambiente });
    modelos[config.id] = config.modelo;
  }
  return { motores, portas, modelos };
}
