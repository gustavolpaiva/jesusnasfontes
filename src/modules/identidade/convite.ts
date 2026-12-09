import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { obterDb } from "@/db/cliente";
import { convite, verificacao } from "@/db/schema/entrada";
import { usuario } from "@/db/schema/fundacao";
import { enviarEmail, modeloConvite } from "@/lib/email";
import { urlBase } from "@/lib/env";
import { chaveFalhasDoCodigo, zerarLimite } from "./limite";
import { normalizarEmail } from "./normalizar-email";

// Sem `server-only`: o comando `pnpm convidar` também usa este módulo.

export class ConviteDuplicado extends Error {
  constructor() {
    super("Já existe convite para este endereço.");
    this.name = "ConviteDuplicado";
  }
}

// Convite que vale para entrar: pendente ou aceito (nunca revogado, nunca inexistente).
export async function conviteAtivo(email: string): Promise<boolean> {
  const linhas = await obterDb()
    .select({ id: convite.id })
    .from(convite)
    .where(
      and(
        eq(convite.emailNorm, normalizarEmail(email)),
        inArray(convite.estado, ["pendente", "aceito"]),
      ),
    )
    .limit(1);
  return linhas.length > 0;
}

// Situação do convite numa consulta só (AD6-28): `ativo` com o MESMO critério de `conviteAtivo` (pendente ou aceito) e `emAnalise` só para
// convite do cadastro aberto ativo que ainda espera e-mail ou Admin. Convite de origem `admin` nunca está em análise.
export async function situacaoDoConvite(
  email: string,
): Promise<{ ativo: boolean; emAnalise: boolean }> {
  const linhas = await obterDb()
    .select({ estado: convite.estado, origem: convite.origem, moderacao: convite.moderacao })
    .from(convite)
    .where(eq(convite.emailNorm, normalizarEmail(email)))
    .limit(1);
  const l = linhas[0];
  const ativo = l !== undefined && (l.estado === "pendente" || l.estado === "aceito");
  const emAnalise =
    ativo &&
    l.origem === "aberto" &&
    (l.moderacao === "aguardando_email" || l.moderacao === "aguardando_admin");
  return { ativo, emAnalise };
}

// O e-mail de convite: o endereço do site e a instrução de pedir o acesso, sem link de entrada. É o
// único caminho que o envia (convidar e o reenvio da tela de convites passam por aqui). Devolve se a
// mensagem saiu; nunca lança por falha de envio (o transporte já registra o código do erro).
export async function enviarConvite(emailNorm: string): Promise<boolean> {
  return enviarEmail(modeloConvite({ para: emailNorm, urlEntrar: `${urlBase()}/entrar` }));
}

// Grava o convite pendente e o usuário (a biblioteca recusa entrar com usuário inexistente) e
// envia o e-mail de convite. Convite pendente ou aceito: ConviteDuplicado. Devolve se o e-mail saiu
// (o convite fica registrado mesmo quando não sai; `enviar: false` conta como não enviado).
export async function convidar(
  email: string,
  criadoPor: string | null,
  opcoes: { papel?: "estudante" | "admin"; enviar?: boolean } = {},
): Promise<{ enviado: boolean }> {
  const emailNorm = normalizarEmail(email);
  const papel = opcoes.papel ?? "estudante";
  await obterDb().transaction(async (tx) => {
    const existente = await tx
      .select({ estado: convite.estado })
      .from(convite)
      .where(eq(convite.emailNorm, emailNorm))
      .limit(1);
    if (existente[0] && existente[0].estado !== "revogado") throw new ConviteDuplicado();
    if (existente[0]) {
      await tx
        .update(convite)
        // Reconvite do Admin é a aprovação (AD6-29): o convite volta `admin`/`aprovada`, inclusive o recusado.
        .set({
          estado: "pendente",
          revogadoEm: null,
          criadoPor,
          origem: "admin",
          moderacao: "aprovada",
        })
        .where(eq(convite.emailNorm, emailNorm));
    } else {
      await tx.insert(convite).values({ emailNorm, estado: "pendente", criadoPor });
    }
    await tx.insert(usuario).values({ email: emailNorm, role: papel }).onConflictDoNothing();
  });
  if (opcoes.enviar === false) return { enviado: false };
  return { enviado: await enviarConvite(emailNorm) };
}

// Marca o convite como aceito e apaga as verificações que sobraram daquele endereço (links e
// códigos ainda não usados), para nada que foi pedido antes valer depois da entrada. É o ponto único
// por onde passa toda entrada bem-sucedida (link e código): aqui também zeram as falhas do código
// do endereço. Só aqui: pedido de acesso, reenvio e saída nunca zeram (um terceiro sem credencial
// não pode ganhar palpites).
export async function aceitarConvite(email: string): Promise<void> {
  const emailNorm = normalizarEmail(email);
  const db = obterDb();
  await db
    .update(convite)
    .set({ estado: "aceito", aceitoEm: sql`now()` })
    .where(and(eq(convite.emailNorm, emailNorm), eq(convite.estado, "pendente")));
  await moverParaAnaliseDoAdmin(emailNorm);
  await apagarVerificacoesDe(emailNorm);
  await zerarLimite(chaveFalhasDoCodigo(emailNorm));
}

// Cadastro aberto (ABRE-04): entrar prova o e-mail, então a conta passa de `aguardando_email` a `aguardando_admin` e o usuário ganha
// `email_verified`. É a ÚNICA transição que a aplicação faz (o gatilho da 0062 recusa o resto). Convite `admin`, já em análise do Admin, ou
// já decidido não muda nada. A leitura prévia evita travar a conta em toda entrada comum; a trava da conta vem ANTES da do convite, a mesma
// ordem de `admin.moderar_cadastro`, para as duas operações não se prenderem.
async function moverParaAnaliseDoAdmin(emailNorm: string): Promise<void> {
  const db = obterDb();
  const antes = await db
    .select({ origem: convite.origem, moderacao: convite.moderacao })
    .from(convite)
    .where(eq(convite.emailNorm, emailNorm))
    .limit(1);
  if (antes[0]?.origem !== "aberto" || antes[0].moderacao !== "aguardando_email") return;
  try {
    await passarParaAFila(emailNorm);
  } catch (erro) {
    // Fila cheia (06-47.1): o gatilho da 0063 recusa com P0001 a transição que levaria a fila a 201. A confirmação do e-mail NÃO falha e a
    // resposta ao visitante é a mesma (ABRE-06): o convite fica `aguardando_email`, que a tela de análise trata como `aguardando_admin`,
    // e a próxima entrada tenta de novo quando houver vaga. [AUTO-DECISION] sem dado novo, sem log (recusa esperada, só o SQLSTATE importa).
    if (!recusaDaFilaCheia(erro)) throw erro;
  }
}

function recusaDaFilaCheia(erro: unknown): boolean {
  let atual: unknown = erro;
  for (let i = 0; i < 5 && atual !== null && typeof atual === "object"; i++) {
    if ((atual as { code?: unknown }).code === "P0001") return true;
    atual = (atual as { cause?: unknown }).cause;
  }
  return false;
}

async function passarParaAFila(emailNorm: string): Promise<void> {
  const db = obterDb();
  await db.transaction(async (tx) => {
    await tx
      .select({ id: usuario.id })
      .from(usuario)
      .where(eq(usuario.email, emailNorm))
      .for("update");
    const movidos = await tx
      .update(convite)
      .set({ moderacao: "aguardando_admin" })
      .where(
        and(
          eq(convite.emailNorm, emailNorm),
          eq(convite.origem, "aberto"),
          eq(convite.moderacao, "aguardando_email"),
          inArray(convite.estado, ["pendente", "aceito"]),
        ),
      )
      .returning({ id: convite.id });
    if (movidos.length > 0) {
      await tx.update(usuario).set({ emailVerified: true }).where(eq(usuario.email, emailNorm));
    }
  });
}

// Código de 6 dígitos: identificador `sign-in-otp-<e-mail>`. Link: o valor guarda o e-mail em JSON.
export async function apagarVerificacoesDe(emailNorm: string): Promise<void> {
  await obterDb()
    .delete(verificacao)
    .where(
      or(
        eq(verificacao.identifier, `sign-in-otp-${emailNorm}`),
        and(
          like(verificacao.value, '{"type":"magic-link"%'),
          sql`${verificacao.value}::jsonb ->> 'email' = ${emailNorm}`,
        ),
      ),
    );
}

// Esgotamento do código: remove SÓ o código daquele endereço (identificador exato, parametrizado).
// Os links pendentes do mesmo endereço e tudo de outros endereços ficam: quem só conhece o e-mail
// não pode, errando o código, cancelar a entrada de quem recebeu o link.
// Regra única: para cada endereço vale no máximo um código, o MAIS RECENTE. Instrução idempotente
// e atômica, sem trava mantida, pelo identificador exato do código (links nunca). A recência vem de
// `expires_at`: a biblioteca, ao regravar um código de palpite errado, preserva o vencimento
// original (o `created_at` e o id são novos, por isso não servem). Corrige o estado depois da
// emissão e depois de um palpite que falhou, quando a regravação pode ter trazido de volta um
// código mais antigo que o de um reenvio simultâneo.
/**
 * De um mesmo identificador de código, fica só a linha que vence por último. Um palpite errado faz a
 * biblioteca regravar o código que ela leu; se um pedido novo entrou no meio, o antigo volta ao lado do
 * novo. Vale para todo código de 6 dígitos (entrada e confirmação de apagar a conta).
 */
export async function manterSoVerificacaoMaisRecente(identificador: string): Promise<void> {
  await obterDb().execute(sql`
    delete from "auth"."verification" v
    where v.identifier = ${identificador}
      and exists (
        select 1 from "auth"."verification" w
        where w.identifier = v.identifier and w.expires_at > v.expires_at)`);
}

export async function manterSoCodigoMaisRecente(emailNorm: string): Promise<void> {
  await manterSoVerificacaoMaisRecente(`sign-in-otp-${normalizarEmail(emailNorm)}`);
}

export async function apagarCodigoDe(emailNorm: string): Promise<void> {
  await obterDb()
    .delete(verificacao)
    .where(eq(verificacao.identifier, `sign-in-otp-${normalizarEmail(emailNorm)}`));
}
