import { z } from "zod";

// Esquema do atestado público do portão do gabarito (plano 04-23b, ASST-13, AD-07): o arquivo `data/assistente-aprovacao.json` é
// uma LISTA de aprovações, uma por (motor, modelo, versão de instruções), versionada no repositório público. Quem o escreve é o
// gerador do atestado (plano 04-43); quem o lê é o passo de carga do build (plano 04-25), que registra cada entrada pela função
// `acervo.assistente_registrar_aprovacao` do banco (migração 0050, plano 04-23a).
//
// O arquivo é PÚBLICO e por isso FECHADO: só identificadores, hashes e contagens. Nenhum campo traz texto de pergunta, resposta,
// identificação de Estudante, caminho da pasta privada nem trecho da execução; a prova da execução é privada e se liga ao atestado
// só por `execucao_sha256`. Os formatos abaixo são EXATAMENTE os que a função do banco aceita (a 0050 reprova com 22023 o que
// aqui passasse), de modo que arquivo válido aqui nunca é recusado por formato no carregamento.
//
// LIMITE DO DESENHO (declarado, A-9 segue ADIADO, AD-14): o formato rígido não prova a autoria do arquivo. Quem escreve no
// repositório escreve um atestado; o que o liga ao mundo é `execucao_sha256` (confere com o JSON privado), a revisão do atestado
// pela outra família de modelo e o fato de ligar o Assistente ser ato do Admin com segundo fator.

const HEX_64 = /^[0-9a-f]{64}$/;
/** Commit COMPLETO do arquivo de critérios: SHA-1 (40) ou SHA-256 (64); abreviado não vale. */
const COMMIT_COMPLETO = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MOTOR = /^[a-z0-9-]{1,80}$/;
/** ASCII visível, sem espaço (o modelo da Cloudflare tem `@`, `/`, `.` e `-`). */
const MODELO = /^[!-~]{1,200}$/;
const CHAVE_DE_METRICA = /^[a-z][a-z0-9_]{0,59}$/;

export const MAXIMO_DE_METRICAS = 32;
export const MAXIMO_DA_METRICA = 1_000_000_000_000;
/** Teto de aprovações no arquivo (o Assistente tem 2 motores e 2 ou 3 modelos candidatos: folga larga, nunca ilimitado). */
export const MAXIMO_DE_APROVACOES = 64;

const hex64 = z.string().regex(HEX_64);

/**
 * Só contagens: objeto simples de até 32 chaves de formato fechado com valores numéricos finitos de 0 a 10^12. A conferência é sobre
 * a ENTRADA crua (`z.custom`): um `record` do zod descarta `__proto__` em silêncio e cita a chave no caminho do erro, e a chave de uma
 * métrica é justamente o lugar onde um texto de pergunta poderia ser escondido. O erro nomeia o campo `metricas`, nunca a chave.
 */
function metricasSaoSoContagens(valor: unknown): boolean {
  if (valor === null || typeof valor !== "object" || Array.isArray(valor)) return false;
  const prototipo = Object.getPrototypeOf(valor);
  if (prototipo !== Object.prototype && prototipo !== null) return false;
  const chaves = Object.getOwnPropertyNames(valor);
  if (chaves.length > MAXIMO_DE_METRICAS) return false;
  if (Object.getOwnPropertySymbols(valor).length > 0) return false;
  for (const chave of chaves) {
    if (!CHAVE_DE_METRICA.test(chave)) return false;
    const descritor = Object.getOwnPropertyDescriptor(valor, chave);
    if (descritor === undefined || !("value" in descritor)) return false;
    const numero = descritor.value;
    if (typeof numero !== "number" || !Number.isFinite(numero)) return false;
    if (numero < 0 || numero > MAXIMO_DA_METRICA) return false;
  }
  return true;
}

const esquemaDasMetricas = z.custom<Record<string, number>>(metricasSaoSoContagens, {
  message: "métricas fora do formato (só contagens)",
});

/** Uma aprovação: o que o arnês atestou para um motor, um modelo e uma versão de instruções. Recusa campo extra. */
export const esquemaDaEntradaDeAprovacao = z.strictObject({
  motor: z.string().regex(MOTOR),
  modelo: z.string().regex(MODELO),
  versao_instrucoes: hex64,
  execucao_sha256: hex64,
  criterios_commit: z.string().regex(COMMIT_COMPLETO),
  criterios_sha256: hex64,
  acervo_identidade: hex64,
  /** Só existe entrada de quem passou: reprovação não vai ao arquivo (e `false` nunca é aceito). */
  aprovado: z.literal(true),
  metricas: esquemaDasMetricas,
});

export type EntradaDeAprovacao = z.infer<typeof esquemaDaEntradaDeAprovacao>;

/** A chave que o banco usa para dizer que duas aprovações são "a mesma": igualdade EXATA do triplete (caixa e espaço contam). */
export function chaveDaAprovacao(
  entrada: Pick<EntradaDeAprovacao, "motor" | "modelo" | "versao_instrucoes">,
): string {
  // O motor e a versão não têm espaço nem NUL; o modelo é ASCII visível (sem espaço): a junção por NUL é sem ambiguidade.
  return `${entrada.motor}\u0000${entrada.modelo}\u0000${entrada.versao_instrucoes}`;
}

/** O ARQUIVO `data/assistente-aprovacao.json`: lista de aprovações, sem triplete repetido. Lista vazia vale (nenhuma aprovação ainda). */
export const esquemaDaAprovacao = z
  .array(esquemaDaEntradaDeAprovacao)
  .max(MAXIMO_DE_APROVACOES)
  .superRefine((entradas, ctx) => {
    const vistas = new Set<string>();
    entradas.forEach((entrada, indice) => {
      const chave = chaveDaAprovacao(entrada);
      if (vistas.has(chave)) {
        // Duas entradas para o mesmo triplete: o banco gravaria a primeira e ignoraria a segunda em silêncio.
        ctx.addIssue({ code: "custom", message: "triplete repetido", path: [indice] });
      }
      vistas.add(chave);
    });
  });

export type AprovacoesDoArquivo = z.infer<typeof esquemaDaAprovacao>;

/**
 * Descreve por onde o arquivo reprovou SEM repetir valor nem nome de campo recebido: só índices da lista e os nomes dos campos do
 * próprio esquema (o caminho de um erro nunca desce dentro das métricas, ver acima) e o código do zod. Use isto, nunca
 * `error.issues` cru, para mostrar um atestado recusado: `unrecognized_keys` do zod traz o NOME do campo extra, que é texto livre.
 */
export function descreverRecusa(erro: {
  issues: readonly { path: PropertyKey[]; code: string }[];
}): string[] {
  return erro.issues.map((i) => {
    const onde = i.path.map((p) => (typeof p === "number" ? `[${p}]` : `.${String(p)}`)).join("");
    return `${onde === "" ? "arquivo" : onde}: ${i.code === "unrecognized_keys" ? "campo desconhecido" : i.code}`;
  });
}
