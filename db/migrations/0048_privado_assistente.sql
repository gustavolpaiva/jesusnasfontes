-- 0048 — Assistente: o histórico de perguntas e o aceite do Assistente, dado PRIVADO do Estudante (plano 04-16; ASST-08, ASST-14, ASST-15).
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar função: a função de purga é de outro plano (retenção de 90 dias) e a leitura pelo
-- Admin também; esta migração só cria as duas tabelas, o isolamento delas e a prova de que o papel do Assistente não alcança nada de `privado`.
--
-- O que uma pergunta ao Assistente revela é crença: é dado pessoal sensível. Por isso o histórico mora em `privado`, com a mesma forma do
-- consentimento do aviso (0010): `estudante_id` com chave estrangeira em CASCATA para `auth."user"` (apagar a conta apaga o histórico e o aceite) e
-- RLS ligada e FORÇADA com a política `dono` por `app.estudante_id` (só se chega a elas por `comEstudante`). O exportar da conta lê o catálogo de
-- `privado` e já inclui as duas tabelas, sem mudar código: toda tabela de `privado` precisa ter `estudante_id`, e o bloco do fim confere isso.
--
--   privado.assistente_pergunta         uma linha por pergunta já tratada: o modo, a pergunta, a resposta JÁ VALIDADA (afirmações e
--                                       identificadores de Citação, estado, contagem de descartadas) e a versão das instruções; nunca o texto cru do
--                                       modelo. Uma resposta gravada não se edita (o aplicativo não tem `update`); sai por apagar ou pela retenção.
--   privado.assistente_consentimento    o aceite do Assistente, por versão do texto (sem subir a versão global do aviso, AD-09): chave
--                                       (`estudante_id`, `versao`), hash do texto mostrado e quando foi aceito. Só se acrescenta.
--
-- DECISÃO DE PRIVACIDADE, A CONFIRMAR PELO DONO (AD-05): pergunta classificada como CRISE não tem linha. O check de `modo` não aceita `crise`: nem o
-- texto, nem o modo, nem a hora são guardados, porque uma linha "crise" identificaria, a quem lê o histórico, quem pediu ajuda.
--
-- Privilégio (o bootstrap dá DML por padrão ao `jnf_app` em toda tabela nova de `privado`; aqui se aperta e se prova):
--   jnf_app         histórico: `select, insert, delete`; aceite: `select, insert`; nunca `update`, `truncate`, `references` nem `trigger`
--   jnf_carga       nada
--   jnf_assistente  nada (ASST-08: o Assistente não alcança Anotação, histórico nem aceite; o esquema `privado` nem tem `usage` para ele)
--   public          nada

-- ───────────────────────── tabelas ─────────────────────────

create table if not exists privado.assistente_pergunta (
  id uuid not null default gen_random_uuid(),
  estudante_id uuid not null references auth."user" (id) on delete cascade,
  criada_em timestamptz not null default now(),
  modo text not null,
  pergunta text not null,
  resposta jsonb not null,
  versao_instrucoes text not null,
  -- Nulo quando a recusa veio antes de o provedor ser chamado.
  motor text,
  constraint assistente_pergunta_pk primary key (id),
  -- Lista fechada. `crise` fica DE FORA de propósito (AD-05).
  constraint assistente_pergunta_modo_valido check (modo in ('resposta', 'pessoal', 'sem_fonte')),
  constraint assistente_pergunta_pergunta_tamanho check (char_length(pergunta) between 1 and 2000),
  constraint assistente_pergunta_resposta_objeto check (jsonb_typeof(resposta) = 'object'),
  constraint assistente_pergunta_resposta_tamanho check (octet_length(resposta::text) <= 100000),
  constraint assistente_pergunta_versao_valida check (char_length(versao_instrucoes) between 1 and 200),
  constraint assistente_pergunta_motor_valido check (motor is null or char_length(motor) between 1 and 200)
);

-- O histórico de uma pessoa, a mais recente primeiro; é também o índice da chave estrangeira (apagar a conta não varre a tabela).
create index if not exists assistente_pergunta_estudante_idx
  on privado.assistente_pergunta (estudante_id, criada_em desc);

create table if not exists privado.assistente_consentimento (
  estudante_id uuid not null references auth."user" (id) on delete cascade,
  versao text not null check (versao <> ''),
  texto_hash text not null check (texto_hash <> ''),
  aceito_em timestamptz not null default now(),
  primary key (estudante_id, versao)
);

-- ───────────────────────── RLS forçada e política `dono` (a da 0010) ─────────────────────────

alter table privado.assistente_pergunta enable row level security;
alter table privado.assistente_pergunta force row level security;
alter table privado.assistente_consentimento enable row level security;
alter table privado.assistente_consentimento force row level security;

drop policy if exists dono on privado.assistente_pergunta;
create policy dono on privado.assistente_pergunta
  for all
  using (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid)
  with check (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid);

drop policy if exists dono on privado.assistente_consentimento;
create policy dono on privado.assistente_consentimento
  for all
  using (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid)
  with check (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid);

-- ───────────────────────── privilégios (revoga o padrão do bootstrap) ─────────────────────────

revoke all on privado.assistente_pergunta, privado.assistente_consentimento from public;
revoke all on privado.assistente_pergunta, privado.assistente_consentimento from jnf_app, jnf_carga, jnf_assistente;

grant select, insert, delete on privado.assistente_pergunta to jnf_app;
grant select, insert on privado.assistente_consentimento to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se algo ficou fora da matriz acima:
--   - as duas tabelas existem, com RLS ligada e FORÇADA, dona que não é papel da aplicação e UMA política `dono` idêntica à do consentimento do aviso;
--   - o aplicativo tem exatamente o que a matriz diz (e nada mais, nem em coluna, nem com repasse) e o PUBLIC não tem nada;
--   - o varrer do catálogo: NENHUMA tabela de `privado` (as duas novas, as Anotações, as futuras) dá privilégio ao `jnf_assistente` ou ao `jnf_carga`,
--     nem em coluna, e nenhum dos dois usa ou cria no esquema `privado` (ASST-08, D-30);
--   - toda tabela de `privado` tem `estudante_id` (sem ele o exportar da conta a omitiria ou falharia).
do $$
declare
  novas text[] := array['assistente_pergunta', 'assistente_consentimento'];
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  com_opcao text := 'select with grant option,insert with grant option,update with grant option,delete with grant option,'
    || 'truncate with grant option,references with grant option,trigger with grant option'
    || case when current_setting('server_version_num')::integer >= 170000 then ',maintain with grant option' else '' end;
  nome text;
  papel text;
  t record;
  pol record;
  molde record;
  a record;
  n integer;
begin
  select pg_get_expr(p.polqual, p.polrelid) as usando, pg_get_expr(p.polwithcheck, p.polrelid) as com
    into molde
    from pg_policy p
   where p.polrelid = 'privado.consentimento'::regclass and p.polname = 'dono';
  if not found then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.consentimento sem a politica dono (o molde das novas)';
  end if;

  foreach nome in array novas loop
    select c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole::text as dono
      into t
      from pg_class c
     where c.relnamespace = 'privado'::regnamespace and c.relname = nome and c.relkind in ('r', 'p');
    if not found then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s nao existe', nome);
    end if;
    if not t.relrowsecurity or not t.relforcerowsecurity then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s sem RLS ligada e forcada', nome);
    end if;
    if t.dono in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s, papel %s e dono da tabela', nome, t.dono);
    end if;

    select count(*) into n from pg_policy p where p.polrelid = t.oid;
    if n <> 1 then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s com %s politicas de linha (esperada so a dono)', nome, n);
    end if;
    select p.polname, p.polcmd, p.polroles, pg_get_expr(p.polqual, p.polrelid) as usando,
           pg_get_expr(p.polwithcheck, p.polrelid) as com
      into pol
      from pg_policy p where p.polrelid = t.oid;
    if pol.polname <> 'dono' or pol.polcmd <> '*' or pol.polroles <> array[0]::oid[]
       or pol.usando is distinct from molde.usando or pol.com is distinct from molde.com then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s com politica diferente da dono do consentimento', nome);
    end if;

    -- O aplicativo: o que a matriz diz, e nada além (nem em coluna, nem com repasse).
    if not (has_table_privilege('jnf_app', t.oid, 'select') and has_table_privilege('jnf_app', t.oid, 'insert'))
       or has_table_privilege('jnf_app', t.oid, 'update,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_app', t.oid, 'update,references')
       or has_table_privilege('jnf_app', t.oid, com_opcao) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s, papel jnf_app fora da matriz', nome);
    end if;
    if (nome = 'assistente_pergunta') is distinct from has_table_privilege('jnf_app', t.oid, 'delete') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s, papel jnf_app com delete fora da matriz', nome);
    end if;

    -- O PUBLIC não tem nada.
    for a in
      select x.privilege_type from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
       where c.oid = t.oid and x.grantee = 0
    loop
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.%s, o publico (PUBLIC) tem privilegio', nome);
    end loop;
  end loop;

  -- O varrer do catálogo (ASST-08): o Assistente e a carga não alcançam nada de `privado`, nem as tabelas de planos futuros.
  foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
    if has_schema_privilege(papel, 'privado', 'usage,create') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: esquema privado, papel %s com uso ou criacao', papel);
    end if;
    for t in
      select c.oid, c.relname
        from pg_class c
       where c.relnamespace = 'privado'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
       order by c.relname
    loop
      if has_table_privilege(papel, t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
         or has_any_column_privilege(papel, t.oid, 'select,insert,update,references') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto privado.%s, papel %s', t.relname, papel);
      end if;
    end loop;
  end loop;

  -- Toda tabela de `privado` tem `estudante_id`: o exportar da conta lê o catálogo e falha (ou omitiria) sem ele.
  for t in
    select c.relname
      from pg_class c
     where c.relnamespace = 'privado'::regnamespace and c.relkind in ('r', 'p')
       and not exists (
         select 1 from pg_attribute at
          where at.attrelid = c.oid and at.attname = 'estudante_id' and at.attnum > 0 and not at.attisdropped)
     order by c.relname
  loop
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: tabela privado.%s sem estudante_id (o exportar da conta nao a cobriria)', t.relname);
  end loop;
end
$$;
