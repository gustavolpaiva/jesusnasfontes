import "server-only";
import { sql } from "drizzle-orm";
import { comAdmin } from "@/db/com-admin";
import { registrarErro } from "@/lib/registro";
import { normalizarTexto } from "@/modules/retornos/campos";

// DECIDIR um cadastro aberto pelo id do convite (ABRE-05; AD6-19, AD6-27). O e-mail NUNCA vem da tela: este módulo o resolve no servidor
// (só convite `origem = 'aberto'`) e chama `admin.moderar_cadastro`, a ÚNICA porta que decide e que reexige o Admin com segundo fator no banco.
// O erro do banco chega sanitizado (sem mensagem): a tradução é só por SQLSTATE. Nenhum resultado nem registro carrega o endereço nem o motivo.

export type DecisaoDeCadastro = "aprovada" | "recusada";

export type ResultadoDaModeracao =
  | { ok: true }
  | {
      erro:
        | "sem_segundo_fator"
        | "inexistente"
        | "ja_moderado"
        | "papel_invalido"
        | "motivo_invalido"
        | "falha";
    };

type Erro = Extract<ResultadoDaModeracao, { erro: string }>["erro"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODIGO = /^[A-Za-z0-9_]{1,32}$/;

type Porta = typeof comAdmin;

function codigoDe(erro: unknown): string | undefined {
  let atual: unknown = erro;
  for (let i = 0; i < 5 && atual !== null && typeof atual === "object"; i++) {
    const c = (atual as { code?: unknown }).code;
    if (typeof c === "string" && CODIGO.test(c)) return c;
    atual = (atual as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Traduz o SQLSTATE de `admin.moderar_cadastro`. Pura; nunca lê mensagem; código desconhecido é `falha`. */
export function traduzirErroDeModeracao(erro: unknown): Erro {
  try {
    switch (codigoDe(erro)) {
      case "42501":
        return "sem_segundo_fator";
      case "P0002":
        return "inexistente";
      case "40001":
        return "ja_moderado";
      case "22023":
        // Decisão e motivo são validados antes de chegar ao banco; o que sobra do 22023 é a conta que não é de Estudante.
        return "papel_invalido";
      case "23514":
        return "motivo_invalido";
      default:
        return "falha";
    }
  } catch {
    return "falha";
  }
}

export async function moderarCadastro(
  sessaoId: string,
  conviteId: string,
  decisao: DecisaoDeCadastro,
  motivo: string,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<ResultadoDaModeracao> {
  if (decisao !== "aprovada" && decisao !== "recusada") return { erro: "falha" };
  if (typeof motivo !== "string") return { erro: "motivo_invalido" };
  // A mesma normalização do motivo do retorno (NFC, espaços, classes proibidas, superconjunto das do banco): o `22023` do banco só fica
  // ambíguo (motivo × papel) se esta checagem não existir; depois dela, `22023` é a conta que não é de Estudante.
  const norm = normalizarTexto(motivo);
  if (!norm.ok) return { erro: "motivo_invalido" };
  const limpo = norm.texto;
  const tamanho = Array.from(limpo).length;
  if (tamanho < 3 || tamanho > 1000) return { erro: "motivo_invalido" };
  const id = typeof conviteId === "string" ? conviteId.toLowerCase() : "";
  if (!UUID.test(id)) return { erro: "inexistente" };

  try {
    return await porta(sessaoId, async (tx): Promise<ResultadoDaModeracao> => {
      // Sem segundo fator nada é resolvido: quem não prova o Admin não descobre se o id existe.
      const prova = await tx.execute(
        sql`select acervo.exigir_admin_mfa(${sessaoId}::uuid) as admin`,
      );
      if ((prova.rows[0] as { admin: string | null } | undefined)?.admin == null) {
        return { erro: "sem_segundo_fator" };
      }
      const r = await tx.execute(
        sql`select email_norm from admin.convite where id = ${id}::uuid and origem = 'aberto'`,
      );
      const email = (r.rows[0] as { email_norm: string } | undefined)?.email_norm;
      if (email === undefined) return { erro: "inexistente" };
      await tx.execute(
        sql`select admin.moderar_cadastro(${sessaoId}::uuid, ${email}, ${decisao}, ${limpo})`,
      );
      return { ok: true };
    });
  } catch (erro) {
    const e = traduzirErroDeModeracao(erro);
    if (e === "falha") registrarErro("cadastro-moderar", erro);
    return { erro: e };
  }
}
