import { sql } from "drizzle-orm";
import { comEstudante } from "@/db/com-estudante";
import { registrarErro } from "@/lib/registro";
import { lerRetorno, type Problema } from "./campos";

// O caminho de escrita do Retorno do Estudante (RET-01, RET-02, RET-03; AD6-04, AD6-05; T-06-16, T-06-17).
// O corpo recebido ainda é não confiável: é validado de novo aqui (`lerRetorno`) e gravado SÓ pela porta `comEstudante` (RLS do Estudante),
// com o `estudante_id` vindo do argumento (a sessão), nunca do corpo. O texto e a referência do Retorno são dado pessoal e podem revelar
// crença: nem o resultado, nem o erro, nem o log os carregam. O erro do banco é traduzido por CÓDIGO e NOME DE RESTRIÇÃO; `message`,
// `detail` e `query` nunca são lidos. Este módulo não abre rede nem toca arquivo.

export type ResultadoDoEnvio =
  | { ok: true; id: string }
  | { ok: false; motivo: "invalido"; campo: string; problema: Problema }
  | { ok: false; motivo: "limite" }
  | { ok: false; motivo: "limite-do-dia" }
  | { ok: false; motivo: "repetido" }
  | { ok: false; motivo: "falha" };

export type MotivoDoErro = "limite" | "limite-do-dia" | "repetido" | "invalido" | "falha";

const NIVEIS = 5;

function camposDaCadeia(erro: unknown): { code?: string; constraint?: string } {
  let code: string | undefined;
  let constraint: string | undefined;
  let atual: unknown = erro;
  for (let i = 0; i < NIVEIS && atual !== null && typeof atual === "object"; i++) {
    const c = (atual as { code?: unknown }).code;
    const r = (atual as { constraint?: unknown }).constraint;
    if (code === undefined && typeof c === "string") code = c;
    if (constraint === undefined && typeof r === "string") constraint = r;
    atual = (atual as { cause?: unknown }).cause;
  }
  return { code, constraint };
}

/**
 * Traduz o erro do banco em uma de cinco palavras. Lê só `code` e `constraint` do erro e da cadeia `cause` (até cinco níveis).
 * Nunca lança e nunca lê `message`, `detail` nem `query`.
 */
export function traduzirErroDeRetorno(erro: unknown): MotivoDoErro {
  try {
    const { code, constraint } = camposDaCadeia(erro);
    if (code === "P0001" && constraint === "limite_de_pendentes") return "limite";
    if (code === "P0001" && constraint === "limite_por_dia") return "limite-do-dia";
    if (code === "23505" && constraint === "retorno_duplicado") return "repetido";
    if (code === "23514") return "invalido";
    return "falha";
  } catch {
    return "falha";
  }
}

type Porta = typeof comEstudante;

/**
 * Valida e grava um Retorno do Estudante. `porta` existe para os testes a trocarem; o código da aplicação não a passa.
 * Nunca lança e nunca devolve o texto nem a referência.
 */
export async function enviarRetorno(
  estudanteId: string,
  bruto: unknown,
  { porta = comEstudante }: { porta?: Porta } = {},
): Promise<ResultadoDoEnvio> {
  const lido = lerRetorno(bruto);
  if (!lido.ok)
    return { ok: false, motivo: "invalido", campo: lido.campo, problema: lido.problema };
  const r = lido.valor;
  try {
    const id = await porta(estudanteId, async (tx) => {
      const res = await tx.execute(
        sql`insert into privado.retorno (estudante_id, tipo, alvo, texto, referencia, origem)
            values (${estudanteId}::uuid, ${r.tipo}, ${r.alvo}, ${r.texto}, ${r.referencia}, ${r.origem})
            returning id`,
      );
      const linha = res.rows[0] as { id?: unknown } | undefined;
      if (typeof linha?.id !== "string") throw new Error("insercao sem id");
      return linha.id;
    });
    return { ok: true, id };
  } catch (erro) {
    const motivo = traduzirErroDeRetorno(erro);
    if (motivo === "limite") return { ok: false, motivo: "limite" };
    if (motivo === "limite-do-dia") return { ok: false, motivo: "limite-do-dia" };
    if (motivo === "repetido") return { ok: false, motivo: "repetido" };
    // O banco recusou o formato (a aplicação já validou: só chega aqui se os dois divergirem); sem campo conhecido, o nome genérico.
    if (motivo === "invalido")
      return { ok: false, motivo: "invalido", campo: "forma", problema: "forma" };
    registrarErro("retorno-enviar", erro);
    return { ok: false, motivo: "falha" };
  }
}
