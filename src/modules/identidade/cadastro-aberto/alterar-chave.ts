import "server-only";
import { sql } from "drizzle-orm";
import { comAdmin } from "@/db/com-admin";
import { registrarErro } from "@/lib/registro";

// A ALTERAÇÃO da chave do cadastro aberto (ABRE-02, ABRE-03; AD6-25, AD6-43). A garantia está no banco
// (`admin.alterar_cadastro_aberto`, 0061): segundo fator, liberação jurídica e referência. Esta camada chama essa função, a ÚNICA
// porta, e traduz o código do erro num resultado fechado. Nunca repassa nem lê o texto do erro do banco, salvo para distinguir a
// recusa por liberação jurídica (mensagem fixa nossa `texto_juridico_nao_liberado`, nunca devolvida).
// NÃO há diretiva de Server Action aqui: o que o navegador chama é `acoes-chave.ts`.

export type ResultadoDaAlteracao =
  | { ok: true }
  | { erro: "sem_segundo_fator" | "texto_juridico_nao_liberado" | "referencia_invalida" | "falha" };

type Porta = typeof comAdmin;
type Erro = Extract<ResultadoDaAlteracao, { erro: string }>["erro"];

const CODIGO = /^[A-Za-z0-9_]{1,32}$/;
const MARCA_JURIDICA = "texto_juridico_nao_liberado";

function descer(erro: unknown): { codigo?: string; juridico: boolean } {
  let atual: unknown = erro;
  let codigo: string | undefined;
  let juridico = false;
  for (let i = 0; i < 5 && atual !== null && typeof atual === "object"; i++) {
    const c = (atual as { code?: unknown }).code;
    if (codigo === undefined && typeof c === "string" && CODIGO.test(c)) codigo = c;
    const m = (atual as { message?: unknown }).message;
    if (typeof m === "string" && m.includes(MARCA_JURIDICA)) juridico = true;
    atual = (atual as { cause?: unknown }).cause;
  }
  return { codigo, juridico };
}

/** Pura; nunca lança. 42501 com a marca jurídica distingue-se do segundo fator; código desconhecido é `falha`. */
export function traduzirErroDaChave(erro: unknown): Erro {
  try {
    const { codigo, juridico } = descer(erro);
    if (codigo === "42501") return juridico ? "texto_juridico_nao_liberado" : "sem_segundo_fator";
    if (codigo === "22023") return "referencia_invalida";
    return "falha";
  } catch {
    return "falha";
  }
}

/** Aparar as pontas; vazia vira nulo (desligar sem referência, AD6-25). O banco confere tamanho e invisíveis. */
function referenciaLimpa(bruta: unknown): string | null | undefined {
  if (bruta === null || bruta === undefined) return null;
  if (typeof bruta !== "string") return undefined;
  const t = bruta.normalize("NFC").trim();
  return t === "" ? null : t;
}

export async function alterarCadastroAberto(
  sessaoId: string,
  aberto: boolean,
  referencia: string | null,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<ResultadoDaAlteracao> {
  const ref = referenciaLimpa(referencia);
  if (typeof aberto !== "boolean" || ref === undefined) return { erro: "referencia_invalida" };
  try {
    await porta(sessaoId, async (tx) => {
      await tx.execute(
        sql`select admin.alterar_cadastro_aberto(${sessaoId}::uuid, ${aberto}, ${ref}::text)`,
      );
    });
    return { ok: true };
  } catch (erro) {
    let e = traduzirErroDaChave(erro);
    // A camada de banco (`sanitizarErroDeBanco`) tira a mensagem do erro, então a marca jurídica não chega em produção: ao LIGAR,
    // uma recusa 42501 com a sessão VÁLIDA (a função do banco confere o segundo fator primeiro) só pode ser a liberação jurídica.
    if (e === "sem_segundo_fator" && aberto) {
      try {
        const mfa = await porta(sessaoId, async (tx) => {
          const r = await tx.execute(sql`select acervo.exigir_admin_mfa(${sessaoId}::uuid) as v`);
          return (r.rows[0] as { v: string | null } | undefined)?.v ?? null;
        });
        if (mfa !== null) e = "texto_juridico_nao_liberado";
      } catch (segunda) {
        registrarErro("cadastro-aberto-alterar-causa", segunda);
      }
    }
    if (e === "falha") registrarErro("cadastro-aberto-alterar", erro);
    return { erro: e };
  }
}
