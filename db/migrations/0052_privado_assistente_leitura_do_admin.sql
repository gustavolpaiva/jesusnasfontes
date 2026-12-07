-- 0052 — Assistente: a leitura das perguntas e respostas pelo Admin com segundo fator e a existência da aprovação do gabarito (plano 04-31a;
-- ASST-15, ASST-10; AD-01, AD-02; T-04-87, T-04-88). Idempotente. Sem segredo. SEM tabela, SEM esquema, SEM extensão, SEM política e SEM
-- privilégio novo em tabela: só duas funções. O número 0052 ficou reservado a este plano; o executor aplica fora de ordem, com aviso (as
-- migrações 0053 e 0054 já existem e esta não as altera: migração aplicada é imutável).
--
--   acervo.assistente_admin_ler_perguntas(sessao, antes_em, antes_id, limite)
--       a leitura de TODOS os Estudantes, SÓ para o Admin com segundo fator. Devolve as perguntas dos últimos 90 dias (intervalo fixo no texto da
--       função: quem chama não o escolhe), da mais nova para a mais antiga, em páginas de até 100 linhas (`limite` de 1 a 100), com o cursor
--       (instante e id da última linha da página anterior). Cada linha traz só o id da linha (para o cursor), um identificador curto do
--       Estudante (os 8 primeiros caracteres hexadecimais do id: nunca e-mail, nunca nome), o instante, o modo, a pergunta e a resposta JÁ VALIDADA.
--       Sem sessão de Admin com segundo fator (Estudante comum, Admin sem segundo fator, sessão vencida ou inexistente) a função FALHA FECHADO com
--       42501, antes de ler qualquer linha. Só LEITURA: não escreve nem apaga nada em `privado`.
--
--       POR QUE FUNÇÃO E NÃO UMA SEGUNDA POLÍTICA: a tabela tem RLS FORÇADA e o catálogo exige UMA política só (`dono`, por `app.estudante_id`;
--       0048 e `tests/integration/isolamento/catalogo.test.ts`). Uma política `admin_le` quebraria essa exigência nas duas tabelas de `privado`.
--       A função usa o mesmo caminho da retenção (0051): percorre `auth."user"` e, para cada Estudante, põe o MESMO contexto que `comEstudante` põe
--       (`app.estudante_id`, só na transação) e lê só as linhas dele pela política `dono`, que segue sendo a única. Guarda, a cada passo, só as
--       `limite` mais novas já vistas (a memória fica limitada), e DEVOLVE o contexto do chamador no fim. A política `dono` segue valendo para todo
--       o resto; o Admin NÃO ganha escrita nem remoção.
--
--   acervo.assistente_aprovacao_existe(motor, modelo, versao_instrucoes) returns boolean
--       existe aprovação do gabarito para o triplete? O `jnf_app` não lê a tabela (0050): esta é a única janela, e devolve só verdadeiro ou falso
--       (nenhum hash, nenhuma métrica). Triplete nulo ou sem linha devolve falso.
--
-- `security definer`, `search_path` fixo em pg_catalog, dono que não é papel da aplicação, `execute` revogado de `public` e de todos os papéis e
-- concedido só ao `jnf_app`. `jnf_assistente` e `jnf_carga` não executam. Mensagens de erro fixas, nunca com valor de linha.
--
-- Códigos de `assistente_admin_ler_perguntas`: 42501 sessão sem segundo fator (vem ANTES de qualquer outra checagem); 22023 limite fora de 1 a 100
-- ou cursor incompleto (só um dos dois campos).

-- ───────────────────────── a leitura do Admin ─────────────────────────

create or replace function acervo.assistente_admin_ler_perguntas(
  p_sessao uuid,
  p_antes_em timestamptz default null,
  p_antes_id uuid default null,
  p_limite integer default 20
)
returns table (id uuid, estudante_curto text, instante text, modo text, pergunta text, resposta jsonb)
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_corte constant timestamptz := now() - interval '90 days';
  v_antes text := current_setting('app.estudante_id', true);
  v_admin uuid;
  v_estudante uuid;
  v_acumulado jsonb := '[]'::jsonb;
  v_novas jsonb;
begin
  -- A prova do segundo fator vem ANTES de tudo: o pedido não aprende nada sobre o que vem depois.
  v_admin := acervo.exigir_admin_mfa(p_sessao);
  if v_admin is null then
    raise exception 'sessão sem segundo fator' using errcode = '42501';
  end if;
  if p_limite is null or p_limite < 1 or p_limite > 100 then
    raise exception 'limite fora do intervalo' using errcode = '22023';
  end if;
  if (p_antes_em is null) <> (p_antes_id is null) then
    raise exception 'cursor incompleto' using errcode = '22023';
  end if;

  for v_estudante in select u.id from auth."user" u loop
    -- O mesmo contexto de `comEstudante`: valido só até o fim da transação, e a política `dono` o lê.
    perform set_config('app.estudante_id', v_estudante::text, true);
    select coalesce(jsonb_agg(l.linha), '[]'::jsonb) into v_novas
      from (
        select jsonb_build_object(
                 'id', p.id::text,
                 'estudante_curto', left(p.estudante_id::text, 8),
                 'instante', to_char(p.criada_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                 'modo', p.modo,
                 'pergunta', p.pergunta,
                 'resposta', p.resposta) as linha
          from privado.assistente_pergunta p
         where p.estudante_id = v_estudante
           and p.criada_em > v_corte
           and (p_antes_em is null or (p.criada_em, p.id) < (p_antes_em, p_antes_id))
         order by p.criada_em desc, p.id desc
         limit p_limite
      ) l;
    -- Mantém só as `p_limite` mais novas de tudo o que já foi visto (instante em formato fixo e id em hexadecimal minúsculo: a ordem do texto é a
    -- ordem de (criada_em, id)).
    select coalesce(jsonb_agg(m.linha order by m.linha->>'instante' desc, m.linha->>'id' desc), '[]'::jsonb) into v_acumulado
      from (
        select e.linha
          from jsonb_array_elements(v_acumulado || v_novas) as e(linha)
         order by e.linha->>'instante' desc, e.linha->>'id' desc
         limit p_limite
      ) m;
  end loop;

  -- Devolve o contexto do chamador (nulo e vazio valem o mesmo para a política: `nullif(..., '')`).
  perform set_config('app.estudante_id', coalesce(v_antes, ''), true);

  return query
    select t.id, t.estudante_curto, t.instante, t.modo, t.pergunta, t.resposta
      from jsonb_to_recordset(v_acumulado) as t(id uuid, estudante_curto text, instante text, modo text, pergunta text, resposta jsonb)
     order by t.instante desc, t.id desc;
end
$$;

-- ───────────────────────── a existência da aprovação ─────────────────────────

create or replace function acervo.assistente_aprovacao_existe(p_motor text, p_modelo text, p_versao_instrucoes text)
returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1
      from acervo.assistente_aprovacao a
     where a.motor = p_motor and a.modelo = p_modelo and a.versao_instrucoes = p_versao_instrucoes)
$$;

-- ───────────────────────── privilégios ─────────────────────────

revoke all on function acervo.assistente_admin_ler_perguntas(uuid, timestamptz, uuid, integer) from public;
revoke all on function acervo.assistente_admin_ler_perguntas(uuid, timestamptz, uuid, integer) from jnf_app, jnf_carga, jnf_assistente;
grant execute on function acervo.assistente_admin_ler_perguntas(uuid, timestamptz, uuid, integer) to jnf_app;

revoke all on function acervo.assistente_aprovacao_existe(text, text, text) from public;
revoke all on function acervo.assistente_aprovacao_existe(text, text, text) from jnf_app, jnf_carga, jnf_assistente;
grant execute on function acervo.assistente_aprovacao_existe(text, text, text) to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se algo ficou fora da matriz acima:
--   - cada nome tem UMA assinatura só;
--   - cada função é `security definer`, de `search_path` fixo em pg_catalog e de dono que não é papel da aplicação;
--   - só o dono e o `jnf_app` têm privilégio na função, e só EXECUTE, sem repasse; o PUBLIC não tem nada;
--   - o que cada papel de fato alcança (inclui papel de que é membro): só o `jnf_app` executa;
--   - as duas tabelas de `privado.assistente_*` seguem com UMA política só, a `dono` (a leitura do Admin NÃO é política), e o `jnf_app` segue sem
--     `update` nelas (o Admin não ganha escrita).
do $$
declare
  funcoes regprocedure[] := array['acervo.assistente_admin_ler_perguntas(uuid, timestamptz, uuid, integer)'::regprocedure,
                                  'acervo.assistente_aprovacao_existe(text, text, text)'::regprocedure];
  nomes text[] := array['assistente_admin_ler_perguntas', 'assistente_aprovacao_existe'];
  tabelas text[] := array['assistente_pergunta', 'assistente_consentimento'];
  funcao regprocedure;
  p record;
  a record;
  papel text;
  tabela text;
  n integer;
  i integer;
begin
  for i in 1 .. array_length(funcoes, 1) loop
    funcao := funcoes[i];
    if (select count(*) from pg_proc pr where pr.proname = nomes[i] and pr.pronamespace = 'acervo'::regnamespace) <> 1 then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: a funcao %s tem mais de uma assinatura', funcao);
    end if;
    select pr.prosecdef, pr.proconfig, pr.proowner into p from pg_proc pr where pr.oid = funcao;
    if not p.prosecdef then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: a funcao %s nao e security definer', funcao);
    end if;
    if p.proconfig is distinct from array['search_path=pg_catalog'] then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: a funcao %s nao tem search_path fixo em pg_catalog', funcao);
    end if;
    if p.proowner in ('jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s e dono da funcao %s', p.proowner::regrole, funcao);
    end if;
    for a in
      select x.grantee, x.privilege_type, x.is_grantable
        from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
       where pr.oid = funcao
    loop
      if a.grantee = 0 then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: o publico (PUBLIC) executa a funcao %s', funcao);
      end if;
      if a.grantee <> p.proowner and a.grantee <> 'jnf_app'::regrole::oid then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem privilegio na funcao %s', a.grantee::regrole, funcao);
      end if;
      if a.grantee <> p.proowner and (a.is_grantable or a.privilege_type <> 'EXECUTE') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem mais que EXECUTE, ou o repasse, na funcao %s', a.grantee::regrole, funcao);
      end if;
    end loop;
    foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
      if has_function_privilege(papel, funcao, 'execute') is distinct from (papel = 'jnf_app') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s com execucao fora da matriz na funcao %s', papel, funcao);
      end if;
    end loop;
  end loop;

  foreach tabela in array tabelas loop
    select count(*) into n from pg_policy pol where pol.polrelid = to_regclass('privado.' || tabela);
    if n <> 1 then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s com %s politicas de linha (a leitura do Admin nao e politica; so a dono)', tabela, n);
    end if;
    if has_table_privilege('jnf_app', to_regclass('privado.' || tabela), 'update') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s, papel jnf_app com update', tabela);
    end if;
  end loop;

  if to_regclass('acervo.assistente_aprovacao') is null then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: tabela acervo.assistente_aprovacao ausente, nada foi verificado';
  end if;
end
$$;
