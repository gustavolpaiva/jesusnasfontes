import { z } from "zod";

// Contrato das variáveis de ambiente. Os leitores são preguiçosos: cada área só valida o que usa,
// no momento em que é chamada. Quem precisa de uma variável chama a função da área; nenhum outro
// arquivo lê `process.env` diretamente. Este módulo não importa `server-only` porque os scripts
// executados com tsx também o usam.

type Fonte = Record<string, string | undefined>;

// Texto vazio equivale a variável ausente.
function semVazios(fonte: Fonte): Fonte {
  return Object.fromEntries(Object.entries(fonte).filter(([, valor]) => valor !== ""));
}

// O erro lista só os NOMES das variáveis com problema, nunca valores.
function ler<T extends z.ZodType>(area: string, esquema: T, fonte: Fonte): z.infer<T> {
  const resultado = esquema.safeParse(semVazios(fonte));
  if (!resultado.success) {
    const nomes = [...new Set(resultado.error.issues.map((item) => String(item.path[0] ?? "?")))];
    throw new Error(`Variáveis de ambiente ausentes ou inválidas (${area}): ${nomes.join(", ")}`);
  }
  return resultado.data;
}

const texto = z.string().min(1);

const esquemaDestinoDoBanco = z.object({
  NEON_HOST: texto,
  NEON_POOLER_HOST: texto.optional(),
  NEON_DATABASE: texto,
  PGSSLMODE: texto.optional(),
});

const esquemaBanco = esquemaDestinoDoBanco.extend({
  JNF_APP_PASSWORD: texto,
  JNF_MIGRA_PASSWORD: texto,
  JNF_CARGA_PASSWORD: texto,
  JNF_ASSISTENTE_PASSWORD: texto,
});

// As quatro senhas: só quem prepara o banco (bootstrap dos papéis) as usa juntas.
export function envBanco(fonte: Fonte = process.env) {
  return ler("banco", esquemaBanco, fonte);
}

const SENHA_DO_PAPEL = {
  app: "JNF_APP_PASSWORD",
  migra: "JNF_MIGRA_PASSWORD",
  carga: "JNF_CARGA_PASSWORD",
  assistente: "JNF_ASSISTENTE_PASSWORD",
} as const;

export type PapelDoBanco = keyof typeof SENHA_DO_PAPEL;

// O destino do banco e a senha de UM papel, só. O aplicativo em execução (Vercel) usa o papel `app`:
// exigir também as senhas de migração, carga e Assistente obrigaria a pôr no ambiente dele segredos
// que ele nunca usa (privilégio mínimo). O erro lista só NOMES.
export function envBancoDoPapel(papel: PapelDoBanco, fonte: Fonte = process.env) {
  const nome = SENHA_DO_PAPEL[papel];
  const dados = ler("banco", esquemaDestinoDoBanco.extend({ [nome]: texto }), fonte) as z.infer<
    typeof esquemaDestinoDoBanco
  > &
    Record<string, string>;
  return { ...dados, senha: dados[nome] as string };
}

const esquemaBootstrap = z.object({ DATABASE_URL_OWNER: texto });

export function envBootstrap(fonte: Fonte = process.env) {
  return ler("bootstrap", esquemaBootstrap, fonte);
}

const esquemaAuth = z.object({
  BETTER_AUTH_SECRET: z.string().min(32),
  APP_URL: z.url().optional(),
});

export function envAuth(fonte: Fonte = process.env) {
  return ler("autenticação", esquemaAuth, fonte);
}

const esquemaEmail = z
  .object({
    MAIL_TRANSPORT: z.enum(["arquivo", "resend"]).optional(),
    MAIL_DIR: texto.optional(),
    RESEND_API_KEY: texto.optional(),
    EMAIL_FROM: texto.optional(),
  })
  .superRefine((valores, contexto) => {
    // O transporte padrão é decidido pelo chamador, que conhece o ambiente (ver envEmail).
    if (valores.MAIL_TRANSPORT === "resend") {
      for (const nome of ["RESEND_API_KEY", "EMAIL_FROM"] as const) {
        if (!valores[nome]) contexto.addIssue({ code: "custom", path: [nome], message: "ausente" });
      }
    }
  });

export function envEmail(fonte: Fonte = process.env) {
  // Na Vercel (variável VERCEL presente) o padrão é enviar de verdade; fora dela, gravar em arquivo.
  const padrao = fonte.VERCEL ? "resend" : "arquivo";
  const entrada = semVazios(fonte);
  const bruto = { ...entrada, MAIL_TRANSPORT: entrada.MAIL_TRANSPORT ?? padrao };
  const dados = ler("e-mail", esquemaEmail, bruto);
  return {
    ...dados,
    MAIL_TRANSPORT: dados.MAIL_TRANSPORT ?? padrao,
    MAIL_DIR: dados.MAIL_DIR ?? "test-results/correio",
  };
}

const esquemaAdmin = z.object({ ADMIN_EMAIL_INICIAL: z.email() });

export function envAdmin(fonte: Fonte = process.env) {
  return ler("admin", esquemaAdmin, fonte);
}

const esquemaAviso = z.object({ AVISO_RESPONSAVEL: texto, AVISO_CONTATO: texto });

export function envAviso(fonte: Fonte = process.env) {
  return ler("aviso de privacidade", esquemaAviso, fonte);
}

// O segredo do cron da Vercel (plano 04-21b): OPCIONAL de propósito. O build e o resto do aplicativo não podem exigi-lo; quem o lê é só a
// rota de purga, que FECHA (503) sem ele. A Vercel o envia como `Authorization: Bearer <valor>` quando a variável existe no projeto.
// Só o nome entra em erro e em registro, nunca o valor.
const esquemaCron = z.object({ CRON_SECRET: texto.optional() });

export function envCron(fonte: Fonte = process.env) {
  return ler("cron", esquemaCron, fonte);
}

const esquemaTeste = z.object({
  ALVO_BANCO: z.enum(["local", "neon"]).default("local"),
  PORTA_E2E: z.coerce.number().int().min(1).max(65535).optional(),
  NEXT_DIST_DIR: texto.optional(),
});

export function envTeste(fonte: Fonte = process.env) {
  return ler("teste", esquemaTeste, fonte);
}

// Endereço público da aplicação: APP_URL; senão o endereço da Vercel; senão o local.
export function urlBase(fonte: Fonte = process.env): string {
  const entrada = semVazios(fonte);
  if (entrada.APP_URL) return entrada.APP_URL.replace(/\/+$/, "");
  if (entrada.VERCEL_URL) return `https://${entrada.VERCEL_URL}`;
  const porta = entrada.PORTA_E2E ?? entrada.PORT ?? "3000";
  return `http://localhost:${porta}`;
}
