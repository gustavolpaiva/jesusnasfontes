// Guarda do token e do orçamento dos spikes (plano 04-37a, ASST-13, D-37, G10, T-04-106): o ÚNICO ponto que decide se um script de
// medição pode tocar o provedor real. Os scripts SP-13 e SP-14 (plano 04-37b), o SP-10 e o portão chamam `exigirAutorizacaoDeSpike`
// como PRIMEIRA coisa e, se ela recusar, devolvem `codigo` e `motivo` sem abrir conexão, sem ler banco e sem montar adaptador.
//
// Contrato:
//   - função PURA do ambiente e dos argumentos: nenhum arquivo, rede, relógio, `console` ou `process` é tocado, e as entradas não mudam;
//   - o VALOR do token nunca é guardado, devolvido nem impresso. A guarda só pergunta se o NOME existe no ambiente e tem texto
//     (a leitura vira um booleano na hora; o valor não sai da função);
//   - todo `motivo` é uma constante: nenhum valor de argumento, de URL nem de variável é repetido na recusa;
//   - os scripts usam os VALORES devolvidos (`modo`, `maxPerguntas`, `modelo`, `grupo`, `urlFicticia`) e não leem de novo os mesmos
//     argumentos com outro leitor: dois leitores podem discordar de uma forma de escrita e a guarda é a que vale.
//
// Cobertura declarada: ESTA guarda impede o gasto de uma execução (no máximo 10 perguntas, só com flag e token). Ela é pura e sem
// estado: NÃO conta execuções do mesmo dia nem consulta o livro de cota. O teto de 10 perguntas por modelo por DIA é disciplina do
// operador dos planos 04-40 a 04-42 (uma execução por modelo por dia), não é imposto aqui.

import { baseUrlPermitida } from "../../src/modules/assistente/adaptador-openai";

export const NOME_DA_VARIAVEL_DO_TOKEN = "CLOUDFLARE_API_TOKEN";
export const MAX_PERGUNTAS_POR_EXECUCAO = 10;

/** Lista fechada de candidatos de chat da pesquisa (04-RESEARCH, Seção A). Outro modelo exige decisão nova. */
export const MODELOS_CANDIDATOS = [
  "@cf/zai-org/glm-4.7-flash",
  "@cf/google/gemma-4-26b-a4b-it",
  "@cf/mistralai/mistral-small-3.1-24b-instruct",
] as const;

export const MOTIVOS_DE_RECUSA = {
  semToken:
    "BLOQUEADO PELO DONO: token da Cloudflare (CLOUDFLARE_API_TOKEN) ausente do ambiente; nenhuma chamada foi feita. Use --contra-ficticia <url de loopback> para ensaiar sem o provedor.",
  semConfirmacao:
    "O token da Cloudflare está no ambiente, mas falta --confirmo-token-real: ele é a confirmação explícita de que esta execução gasta neurons do provedor real. Nenhuma chamada foi feita.",
  ficticiaInvalida:
    "--contra-ficticia só aceita endereço http de loopback (127.0.0.1, localhost ou [::1]), sem credencial, consulta nem marcador. Nenhuma chamada foi feita.",
  ficticiaComConfirmacao:
    "--contra-ficticia nunca vale junto com --confirmo-token-real: ou é o provedor fictício, ou é o real. Nenhuma chamada foi feita.",
  perguntas: "--max-perguntas deve ser um inteiro de 1 a 10. Nenhuma chamada foi feita.",
  modelo:
    "--modelo deve ser um dos candidatos da lista fechada da pesquisa. Nenhuma chamada foi feita.",
  grupoReservado:
    "--grupo reservado é recusado em qualquer spike: a metade reservada só entra no portão, com decisão do dono. Nenhuma chamada foi feita.",
  argumentos:
    "Argumentos da guarda inválidos: valor ausente, repetido, de forma desconhecida ou nome parecido com o de uma flag da guarda. Nenhuma chamada foi feita.",
} as const;

export type MotivoDeRecusa = (typeof MOTIVOS_DE_RECUSA)[keyof typeof MOTIVOS_DE_RECUSA];

type DadosAutorizados = {
  /** De 1 a 10; 10 quando a flag não foi dada. */
  maxPerguntas: number;
  /** Um dos `MODELOS_CANDIDATOS`, ou `null` (o script mede todos os candidatos que lhe couberem). */
  modelo: (typeof MODELOS_CANDIDATOS)[number] | null;
  /** Só `aberto` passa; `null` quando a flag não foi dada. */
  grupo: "aberto" | null;
};

export type Autorizacao =
  | ({ ok: true; modo: "real" } & DadosAutorizados)
  | ({ ok: true; modo: "ficticio"; urlFicticia: string } & DadosAutorizados)
  | { ok: false; codigo: 2; motivo: MotivoDeRecusa };

export type EntradaDaGuarda = {
  ambiente: Readonly<Record<string, string | undefined>>;
  argumentos: readonly string[];
};

const FLAG_CONFIRMACAO = "--confirmo-token-real";
const FLAGS_COM_VALOR = ["--contra-ficticia", "--max-perguntas", "--modelo", "--grupo"] as const;
const FLAGS_DA_GUARDA: readonly string[] = [...FLAGS_COM_VALOR, FLAG_CONFIRMACAO];

const recusa = (motivo: MotivoDeRecusa): Autorizacao => ({ ok: false, codigo: 2, motivo });

const normalizar = (nome: string): string => nome.toLowerCase().replace(/[^a-z]/g, "");

/**
 * Nome que não é uma flag da guarda mas que um leitor mais frouxo (outra caixa, `_` no lugar de `-`, abreviação, sufixo) poderia
 * tomar por uma: recusa em vez de passar em silêncio com o limite ignorado.
 */
function pareceFlagDaGuarda(nome: string): boolean {
  const n = normalizar(nome.slice(2));
  if (n === "") return false;
  return FLAGS_DA_GUARDA.some((flag) => {
    const g = normalizar(flag.slice(2));
    return g.startsWith(n) || n.startsWith(g);
  });
}

type Lidos = { valores: Map<string, string>; confirmo: boolean };

/** `null` = forma inválida (recusa). Argumentos de outros scripts (`--fatia 1-5`, nomes de arquivo) são ignorados. */
function lerArgumentos(argumentos: unknown): Lidos | null {
  if (!Array.isArray(argumentos)) return null;
  const valores = new Map<string, string>();
  let confirmo = false;
  for (let i = 0; i < argumentos.length; i++) {
    const arg: unknown = argumentos[i];
    if (typeof arg !== "string") return null;
    if (!arg.startsWith("--") || arg === "--") continue;
    const igual = arg.indexOf("=");
    const nome = igual === -1 ? arg : arg.slice(0, igual);
    if (nome === FLAG_CONFIRMACAO) {
      if (igual !== -1) return null;
      confirmo = true;
      continue;
    }
    if (!(FLAGS_COM_VALOR as readonly string[]).includes(nome)) {
      if (pareceFlagDaGuarda(nome)) return null;
      continue;
    }
    let valor: string;
    if (igual !== -1) {
      valor = arg.slice(igual + 1);
    } else {
      const proximo: unknown = argumentos[i + 1];
      if (typeof proximo !== "string" || proximo.startsWith("--")) return null;
      valor = proximo;
      i++;
    }
    if (valores.has(nome)) return null;
    valores.set(nome, valor);
  }
  return { valores, confirmo };
}

/** O NOME está no ambiente (próprio, não herdado) e tem texto? A leitura vira booleano aqui; o valor não sai. */
function tokenPresente(ambiente: Readonly<Record<string, string | undefined>>): boolean {
  if (typeof ambiente !== "object" || ambiente === null) return false;
  if (!Object.hasOwn(ambiente, NOME_DA_VARIAVEL_DO_TOKEN)) return false;
  const valor: unknown = ambiente[NOME_DA_VARIAVEL_DO_TOKEN];
  return typeof valor === "string" && valor.trim() !== "";
}

/** Só endereço http (a regra de loopback do módulo: `baseUrlPermitida` só deixa http passar se for loopback), sem marcador. */
function urlFicticiaValida(url: string): boolean {
  return url.startsWith("http://") && !/[{}]/.test(url) && baseUrlPermitida(url);
}

export function exigirAutorizacaoDeSpike(entrada: EntradaDaGuarda): Autorizacao {
  const lidos = lerArgumentos(entrada?.argumentos);
  if (lidos === null) return recusa(MOTIVOS_DE_RECUSA.argumentos);
  const { valores, confirmo } = lidos;

  const grupo = valores.get("--grupo");
  let grupoAutorizado: "aberto" | null = null;
  if (grupo !== undefined) {
    if (grupo.trim().toLowerCase() === "reservado") return recusa(MOTIVOS_DE_RECUSA.grupoReservado);
    if (grupo !== "aberto") return recusa(MOTIVOS_DE_RECUSA.argumentos);
    grupoAutorizado = "aberto";
  }

  const perguntas = valores.get("--max-perguntas");
  let maxPerguntas = MAX_PERGUNTAS_POR_EXECUCAO;
  if (perguntas !== undefined) {
    // Forma canônica só: sem sinal, zero à esquerda, espaço, decimal nem notação.
    if (!/^(?:[1-9]|10)$/.test(perguntas)) return recusa(MOTIVOS_DE_RECUSA.perguntas);
    maxPerguntas = Number(perguntas);
  }

  const modelo = valores.get("--modelo");
  let modeloAutorizado: (typeof MODELOS_CANDIDATOS)[number] | null = null;
  if (modelo !== undefined) {
    const candidato = MODELOS_CANDIDATOS.find((m) => m === modelo);
    if (candidato === undefined) return recusa(MOTIVOS_DE_RECUSA.modelo);
    modeloAutorizado = candidato;
  }

  const dados: DadosAutorizados = {
    maxPerguntas,
    modelo: modeloAutorizado,
    grupo: grupoAutorizado,
  };

  const urlFicticia = valores.get("--contra-ficticia");
  if (urlFicticia !== undefined) {
    if (confirmo) return recusa(MOTIVOS_DE_RECUSA.ficticiaComConfirmacao);
    if (!urlFicticiaValida(urlFicticia)) return recusa(MOTIVOS_DE_RECUSA.ficticiaInvalida);
    return { ok: true, modo: "ficticio", urlFicticia, ...dados };
  }

  if (!tokenPresente(entrada.ambiente)) return recusa(MOTIVOS_DE_RECUSA.semToken);
  if (!confirmo) return recusa(MOTIVOS_DE_RECUSA.semConfirmacao);
  return { ok: true, modo: "real", ...dados };
}
