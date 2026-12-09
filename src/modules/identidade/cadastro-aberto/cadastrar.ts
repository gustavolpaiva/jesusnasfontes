import "server-only";
import { sql } from "drizzle-orm";
import { obterDb } from "@/db/cliente";
import { registrarErro } from "@/lib/registro";
import { darAcesso, trabalhoEquivalente } from "../acesso";
import { conviteAtivo } from "../convite";
import { consumirLimite, ipDe } from "../limite";
import { chaveDoCadastroPorEmail, chaveDoCadastroPorRede, LIMITES_DO_CADASTRO } from "./campos";

// O núcleo do cadastro aberto (ABRE-04, ABRE-06, ABRE-07, ABRE-08; AD6-24). `email` já vem normalizado (`lerEmailDoCadastro`).
// Devolve nada: a resposta ao visitante é uma só, para e-mail novo, já cadastrado, recusado, teto estourado, fila cheia e chave
// fechada, e o TRABALHO de banco também é o mesmo, na mesma ordem:
//   1 limite da rede · 2 limite do e-mail (os dois SEMPRE) · 3 UMA instrução SQL · 4a `darAcesso` (instrução aceita)
//   ou 4b `conviteAtivo` + `trabalhoEquivalente` (o que `darAcesso` faz com quem não tem convite) quando a instrução foi recusada.
// A instrução cria o convite `aberto`/`pendente`/`aguardando_email` e o usuário `estudante` só quando: os dois limites passaram, a
// chave está aberta e não existe usuário do endereço (cadastro nunca toma conta existente nem cria Admin). O gatilho da 0063 repete
// a chave, a forma da linha e os tetos (50 por dia, 200 na fila) para o papel da aplicação. A mesma chave e os mesmos tetos entram
// também em `p` (leitura, sem trava): sem isso o endereço que já tem usuário nunca chega ao gatilho e recebia e-mail com o teto
// atingido (06-47). Recusa do banco chega por SQLSTATE
// (`sanitizarErroDeBanco` tira a mensagem): 42501 e P0001 são recusa esperada; qualquer outro código é registrado só pelo código.

const RECUSA_DO_BANCO = new Set(["42501", "P0001"]);

function codigoDe(erro: unknown): string | undefined {
  let atual: unknown = erro;
  for (let i = 0; i < 5 && atual !== null && typeof atual === "object"; i++) {
    const c = (atual as { code?: unknown }).code;
    if (typeof c === "string" && /^[A-Za-z0-9_]{1,32}$/.test(c)) return c;
    atual = (atual as { cause?: unknown }).cause;
  }
  return undefined;
}

export async function cadastrar(email: string, cabecalhos: Headers): Promise<void> {
  const { redePorDia, emailPorJanela } = LIMITES_DO_CADASTRO;
  const porRede = await consumirLimite(
    chaveDoCadastroPorRede(ipDe(cabecalhos)),
    redePorDia.maximo,
    redePorDia.janela,
  );
  const porEmail = await consumirLimite(
    chaveDoCadastroPorEmail(email),
    emailPorJanela.maximo,
    emailPorJanela.janela,
  );
  const limitesOk = porRede.permitido && porEmail.permitido;

  let aceita = false;
  try {
    const r = await obterDb().execute<{ ok: boolean }>(sql`
      with p as (
        select (${limitesOk}::boolean
          and admin.cadastro_aberto()
          and (select count(*) from admin.convite c
                where c.origem = 'aberto'
                  and c.criado_em >= date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo')
              < ${LIMITES_DO_CADASTRO.contasPorDia}::int
          and (select count(*) from admin.convite c
                where c.origem = 'aberto' and c.moderacao = 'aguardando_admin' and c.estado in ('pendente', 'aceito'))
              < ${LIMITES_DO_CADASTRO.fila}::int) as ok
      ),
      novo as (
        insert into admin.convite (email_norm, estado, origem, moderacao)
        select ${email}::text, 'pendente', 'aberto', 'aguardando_email'
          from p
         where p.ok and not exists (select 1 from auth."user" u where u.email = ${email}::text)
        on conflict do nothing
        returning email_norm
      ),
      usuario_novo as (
        insert into auth."user" (email, role)
        select email_norm, 'estudante' from novo
        on conflict do nothing
        returning 1
      )
      select ok from p`);
    aceita = r.rows[0]?.ok === true;
  } catch (erro) {
    const codigo = codigoDe(erro);
    if (codigo === undefined || !RECUSA_DO_BANCO.has(codigo)) registrarErro("cadastrar", erro);
  }

  if (aceita) {
    await darAcesso(email, cabecalhos);
  } else {
    await conviteAtivo(email);
    await trabalhoEquivalente(email);
  }
}
