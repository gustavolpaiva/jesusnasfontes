import { createHash } from "node:crypto";
import {
  HASH_DO_CONSENTIMENTO,
  VERSAO_DO_CONSENTIMENTO,
} from "../../src/modules/assistente/texto-de-consentimento";
import { aprovarPelaFuncao } from "./citacao-e2e";
import { contar, escrever } from "./login-e2e";

// Apoio dos e2e das telas do Assistente (plano 04-27). Só para teste; nada daqui é importado por código do produto.
//
//   semearAceiteDoAssistente(email)     grava, direto no banco DA EXECUÇÃO e como dono, o aceite do aviso do Assistente da versão e do hash ATUAIS
//                                       do Estudante já convidado. Desde o plano 04-22 a pergunta de um Estudante sem esse aceite devolve o estado
//                                       `consentimento`: todo e2e que pergunta (o tracer, o layout, o percurso) semeia o aceite por aqui, como
//                                       `consentirParaTeste` faz com o aviso da plataforma. O e2e do próprio aceite NÃO o semeia.
//   semearAFonteDoAssistente()          a Fonte inventada do tracer (resumo em português com uma palavra só dela, parágrafo em inglês, Citação
//                                       aprovada num Estudo de Jo 3:16), para a pergunta `PERGUNTA_DO_PERCURSO` ter resposta com o provedor fictício.
//   semearNoHistorico(id, linhas)       linhas de histórico `sem_fonte` com a idade pedida, para provar a janela de 90 dias, o isolamento entre
//                                       Estudantes e a paginação. Frases escritas para teste: nenhuma pergunta real.

/** O aceite do Assistente da versão e do hash atuais do texto, para o Estudante já convidado com este e-mail. */
export async function semearAceiteDoAssistente(email: string): Promise<void> {
  await escrever(
    `insert into privado.assistente_consentimento (estudante_id, versao, texto_hash)
     select id, $2, $3 from auth."user" where email = $1
     on conflict do nothing`,
    [email.toLowerCase(), VERSAO_DO_CONSENTIMENTO, HASH_DO_CONSENTIMENTO],
  );
}

/** Quantos aceites do Assistente (de qualquer versão) este e-mail tem; com `hash`, só os desta versão atual E deste hash. */
export async function aceitesDoAssistente(email: string, comHashAtual = false): Promise<number> {
  return contar(
    `select count(*) as n from privado.assistente_consentimento c join auth."user" u on u.id = c.estudante_id
      where u.email = $1 and ($2::boolean = false or (c.versao = $3 and c.texto_hash = $4))`,
    [email.toLowerCase(), String(comHashAtual), VERSAO_DO_CONSENTIMENTO, HASH_DO_CONSENTIMENTO],
  );
}

export const FONTE_DO_ASSISTENTE = {
  id: "b0000413-0000-4000-8000-000000000413",
  slug: "fonte-do-assistente-de-teste",
  titulo: "Obra Fictícia do Assistente (teste)",
  trecho: "An invented sentence about a made-up source",
} as const;
export const PERGUNTA_DO_PERCURSO = "O que é o zangarilho do percurso?";
const ESTUDO_ID = "a0000413-0000-4000-8000-000000000413";
const AFIRMACAO_ID = "afirmacao-do-assistente-de-teste";
const MARCACAO = '<b id="marca-do-assistente">with markup</b>';

/** Semeia a Fonte do tracer (as mesmas linhas, `on conflict do nothing`: as specs que a usam compartilham o que já existe). */
export async function semearAFonteDoAssistente(): Promise<void> {
  const estudoHash = createHash("sha256").update(ESTUDO_ID).digest("hex");
  const afirmacaoHash = createHash("sha256").update(AFIRMACAO_ID).digest("hex");
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    // A mesma trava do e2e do Mapa e do tracer: duas execuções que aprovam Citação ao mesmo tempo se serializam.
    await c.query("select pg_advisory_lock(190342)");
    try {
      await c.query(`
        insert into conteudo.trilha (id, nome, ordem, descricao)
        values ('trilha-do-assistente-de-teste', 'Trilha de teste do Assistente', 96, 'x')
        on conflict do nothing;
        insert into conteudo.estudo (id, slug, trilha_id, ordem, titulo, recorte, corpo_md, conteudo_hash)
        values ('${ESTUDO_ID}', 'estudo-do-assistente-de-teste', 'trilha-do-assistente-de-teste', 1,
                'Estudo de teste do Assistente', 'devocional', 'x', '${estudoHash}')
        on conflict do nothing;
        insert into conteudo.estudo_passagem (estudo_id, ordem, versiculo_inicio, versiculo_fim, referencia_texto)
        values ('${ESTUDO_ID}', 1, 43003016, 43003016, 'Jo 3:16')
        on conflict do nothing;
        insert into acervo.fonte (id, nivel, titulo, slug, tipo_texto, idioma, licenca, origem_url, publicada)
        values ('${FONTE_DO_ASSISTENTE.id}', 'primaria', '${FONTE_DO_ASSISTENTE.titulo}', '${FONTE_DO_ASSISTENTE.slug}',
                'integral', 'en', 'dominio-publico', 'https://exemplo.invalid/assistente', true)
        on conflict do nothing;
        insert into acervo.fonte_secao (id, fonte_id, ordem, titulo, slug, resumo_pt)
        values ('${FONTE_DO_ASSISTENTE.slug}/secao', '${FONTE_DO_ASSISTENTE.id}', 1, 'Seção de teste', 'secao',
                'Texto fictício sobre o zangarilho do percurso: a Fonte diz o que foi escrito só para este teste.')
        on conflict do nothing;
        insert into acervo.fonte_paragrafo (id, secao_id, ordem, texto, ref, idioma)
        values ('${FONTE_DO_ASSISTENTE.slug}/1.1', '${FONTE_DO_ASSISTENTE.slug}/secao', 1,
                '${FONTE_DO_ASSISTENTE.trecho}, quoted as «${FONTE_DO_ASSISTENTE.trecho}» ${MARCACAO} that must stay plain text.', '1.1', 'en')
        on conflict do nothing;
        insert into acervo.afirmacao (id, estudo_id, texto, texto_hash, ordem)
        values ('${AFIRMACAO_ID}', '${ESTUDO_ID}', 'Frase de teste do Assistente.', '${afirmacaoHash}', 1)
        on conflict do nothing;
        insert into acervo.citacao (afirmacao_id, fonte_paragrafo_id, trecho, idioma, ordem)
        values ('${AFIRMACAO_ID}', '${FONTE_DO_ASSISTENTE.slug}/1.1', 'An invented sentence', 'en', 1)
        on conflict do nothing`);
      const ja = await contar(
        `select count(*) as n from acervo.aprovacao_afirmacao where afirmacao_id = '${AFIRMACAO_ID}'`,
      );
      if (ja === 0) await aprovarPelaFuncao(AFIRMACAO_ID, "consenso");
    } finally {
      await c.query("select pg_advisory_unlock(190342)");
    }
  } finally {
    await c.end().catch(() => {});
  }
}

/**
 * Acrescenta `quantas` linhas `sem_fonte` ao histórico do Estudante `id`, todas com a idade `diasAtras` (a de índice `g` um minuto mais velha
 * que a anterior, para a ordem ser total) e a pergunta `<prefixo> <g>`. Semeia como dono do banco da execução (a RLS não vale para ele).
 */
export async function semearNoHistorico(
  estudanteId: string,
  linhas: { prefixo: string; diasAtras: number; quantas?: number },
): Promise<void> {
  await escrever(
    `insert into privado.assistente_pergunta (estudante_id, criada_em, modo, pergunta, resposta, versao_instrucoes, motor)
     select $1::uuid, now() - ($2::int * interval '1 day') - (g * interval '1 minute'), 'sem_fonte',
            $3::text || ' ' || g::text, '{"estado":"sem_fonte","descartadas":0}'::jsonb, 'teste-e2e', null
       from generate_series(1, $4::int) as g`,
    [estudanteId, String(linhas.diasAtras), linhas.prefixo, String(linhas.quantas ?? 1)],
  );
}

/** Quantas linhas de histórico o Estudante tem (inclui as vencidas: lê como dono). */
export async function linhasDoHistorico(estudanteId: string): Promise<number> {
  return contar(
    "select count(*) as n from privado.assistente_pergunta where estudante_id = $1::uuid",
    [estudanteId],
  );
}
