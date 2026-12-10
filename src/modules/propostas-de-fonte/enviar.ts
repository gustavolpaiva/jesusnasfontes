import { sql } from "drizzle-orm";
import { comEstudante } from "@/db/com-estudante";
import { registrarErro } from "@/lib/registro";
import { lerProposta, type Problema } from "./campos";

// O caminho de escrita da Proposta de fonte (PROP-01; AD5-01, AD5-08, AD5-10; T-05-26 a T-05-28).
// O corpo recebido ainda é não confiável: é validado de novo aqui (`lerProposta`) e gravado SÓ pela porta `comEstudante` (RLS `dono_envia`),
// com o `estudante_id` vindo do argumento (a sessão), nunca do corpo. O texto da Proposta é dado pessoal e não confiável: nem o resultado,
// nem o erro, nem o log o carregam. O erro do banco é traduzido por CÓDIGO e RESTRIÇÃO; `message`, `detail` e `query` nunca são lidos.
// Este módulo não abre rede nem toca arquivo (a guarda estática do plano 05-03 vigia).

export type ResultadoDoEnvio =
  | { ok: true; id: string }
  | { ok: false; motivo: "invalida"; campo: string; problema: Problema }
  | { ok: false; motivo: "limite" }
  | { ok: false; motivo: "limite-do-dia" }
  | { ok: false; motivo: "duplicada" }
  | { ok: false; motivo: "falha" }
  | { ok: false; motivo: "humano"; fichaNova: string };

export type MotivoDoErro = "limite" | "limite-do-dia" | "duplicada" | "invalida" | "falha";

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
 * Traduz o erro do banco em uma de cinco palavras. Lê só `code` e `constraint` do erro e da cadeia `cause` (até cinco níveis), tanto do
 * `ErroDeBanco` sanitizado quanto do erro cru do driver. Nunca lança e nunca lê `message`, `detail` nem `query`.
 */
export function traduzirErroDeEnvio(erro: unknown): MotivoDoErro {
  try {
    const { code, constraint } = camposDaCadeia(erro);
    if (code === "P0001" && constraint === "limite_de_pendentes") return "limite";
    if (code === "P0001" && constraint === "limite_por_dia") return "limite-do-dia";
    if (code === "23505" && constraint === "proposta_de_fonte_duplicada") return "duplicada";
    if (code === "23514") return "invalida";
    return "falha";
  } catch {
    return "falha";
  }
}

type Porta = typeof comEstudante;

/**
 * Valida e grava uma Proposta do Estudante. `porta` existe para os testes a trocarem; o código da aplicação não a passa.
 * Nunca lança e nunca devolve o texto da Proposta.
 */
export async function enviarProposta(
  estudanteId: string,
  bruto: unknown,
  { porta = comEstudante }: { porta?: Porta } = {},
): Promise<ResultadoDoEnvio> {
  const lida = lerProposta(bruto);
  if (!lida.ok)
    return { ok: false, motivo: "invalida", campo: lida.campo, problema: lida.problema };
  const p = lida.valor;
  try {
    const id = await porta(estudanteId, async (tx) => {
      const r = await tx.execute(
        sql`insert into privado.proposta_de_fonte (estudante_id, autor, titulo, edicao, motivo, endereco, origem)
            values (${estudanteId}::uuid, ${p.autor}, ${p.titulo}, ${p.edicao}, ${p.motivo}, ${p.endereco}, ${p.origem})
            returning id`,
      );
      const linha = r.rows[0] as { id?: unknown } | undefined;
      if (typeof linha?.id !== "string") throw new Error("insercao sem id");
      // O crédito opcional (0065) vai na MESMA transação: sem a Proposta, não há crédito; sem pedido, não há linha (anônimo).
      if (p.creditoNome !== null) {
        await tx.execute(
          sql`insert into privado.credito_de_proposta (proposta_id, estudante_id, nome)
              values (${linha.id}::uuid, ${estudanteId}::uuid, ${p.creditoNome})`,
        );
      }
      return linha.id;
    });
    return { ok: true, id };
  } catch (erro) {
    const motivo = traduzirErroDeEnvio(erro);
    if (motivo === "limite") return { ok: false, motivo: "limite" };
    if (motivo === "limite-do-dia") return { ok: false, motivo: "limite-do-dia" };
    if (motivo === "duplicada") return { ok: false, motivo: "duplicada" };
    // O banco recusou o formato (a aplicação já validou: só chega aqui se os dois divergirem); sem campo conhecido, o nome genérico.
    if (motivo === "invalida")
      return { ok: false, motivo: "invalida", campo: "forma", problema: "forma" };
    registrarErro("proposta-enviar", erro);
    return { ok: false, motivo: "falha" };
  }
}
