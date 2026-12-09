-- 0062 — Cadastro aberto: ORIGEM e MODERAÇÃO no convite e `admin.moderar_cadastro` (plano 06-26; ABRE-04, ABRE-05, ABRE-08, ABRE-09; AD6-12, AD6-16, AD6-19, AD6-26, AD6-29, AD6-34, AD6-40).
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar extensão. Os tetos do cadastro (0063) são de outra migração.
--
--   admin.convite ganha `origem` (`admin`|`aberto`, padrão `admin`), `moderacao` (`aguardando_email`|`aguardando_admin`|`aprovada`|`recusada`, padrão
--   `aprovada`), `moderado_em`, `moderado_por` (`on delete set null`) e `motivo_moderacao` (3 a 1.000, sem invisível). Toda linha que já existe fica
--   `admin`/`aprovada` e se comporta como antes: `conviteAtivo` e a equivalência de `acesso.ts` NÃO mudam de significado (AD6-12). Nenhuma coluna de
--   nome, telefone, IP em claro ou campanha (ABRE-09).
--
--   admin.guarda_moderacao_do_convite()  gatilho `before insert or update` em `admin.convite` (security INVOKER: o que decide é `current_user`).
--     Quando quem escreve é papel da aplicação:
--       INSERT: só `admin`/`aprovada` ou `aberto`/`aguardando_email`, e `moderado_*` e o motivo nulos;
--       UPDATE: a moderação só muda de `aguardando_email` para `aguardando_admin` (entrar, plano 06-29, convite ativo) ou na REABERTURA pelo Admin
--       (`revogado` para `pendente` como `admin`/`aprovada`, AD6-29); qualquer outra mudança de `origem`, `moderacao`, `moderado_*` ou
--       `motivo_moderacao` é 42501. O que a função `security definer` escreve (dona) passa.
--     O INSERT é fechado AQUI (o plano pedia só o update): sem isso a aplicação criaria `aberto`/`aprovada` direto, sem Admin (T-06-44).
--   admin.moderar_cadastro(p_sessao, p_email_norm, p_decisao, p_motivo) returns void   `security definer`, a ÚNICA porta que decide:
--     42501 sem segundo fator · 22023 decisão ou motivo inválido · P0002 convite inexistente · 40001 fora da fila (não está em `aguardando_admin`
--     com estado ativo, ou já moderado) · 22023 se a conta do endereço não é `estudante` (aprovar ou recusar nunca mexe em Admin, T-06-45).
--     Recusar: `estado = 'revogado'`, `revogado_em`, e apaga as sessões da conta e as verificações do endereço NA MESMA transação (T-06-47).
--
-- Privilégios: `jnf_app` já tinha DML de tabela em `admin.convite` (privilégio padrão do bootstrap). Aqui o UPDATE passa a ser POR COLUNA, sem
-- `moderado_em`, `moderado_por` e `motivo_moderacao`. O INSERT segue de tabela (o Drizzle lista todas as colunas com `default` e o Postgres exige
-- o privilégio da coluna citada); quem o limita é o gatilho. `jnf_assistente`, `jnf_carga` e o PUBLIC não alcançam nada daqui.

alter table admin.convite add column if not exists origem text not null default 'admin';
alter table admin.convite add column if not exists moderacao text not null default 'aprovada';
alter table admin.convite add column if not exists moderado_em timestamptz null;
alter table admin.convite add column if not exists moderado_por uuid null;
alter table admin.convite add column if not exists motivo_moderacao text null;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'admin.convite'::regclass and conname = 'convite_moderado_por_fk') then
    -- Apagar a conta do Admin não apaga o convite: `moderado_por` fica nulo.
    alter table admin.convite add constraint convite_moderado_por_fk
      foreign key (moderado_por) references auth."user" (id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'admin.convite'::regclass and conname = 'convite_origem_valida') then
    alter table admin.convite add constraint convite_origem_valida check (origem in ('admin', 'aberto'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'admin.convite'::regclass and conname = 'convite_moderacao_valida') then
    alter table admin.convite add constraint convite_moderacao_valida
      check (moderacao in ('aguardando_email', 'aguardando_admin', 'aprovada', 'recusada'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'admin.convite'::regclass and conname = 'convite_admin_aprovada') then
    alter table admin.convite add constraint convite_admin_aprovada check (origem <> 'admin' or moderacao = 'aprovada');
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'admin.convite'::regclass and conname = 'convite_recusada_revogada') then
    alter table admin.convite add constraint convite_recusada_revogada check (moderacao <> 'recusada' or estado = 'revogado');
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'admin.convite'::regclass and conname = 'convite_motivo_moderacao_tamanho') then
    alter table admin.convite add constraint convite_motivo_moderacao_tamanho
      check (motivo_moderacao is null or char_length(motivo_moderacao) between 3 and 1000);
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'admin.convite'::regclass and conname = 'convite_motivo_moderacao_caractere') then
    alter table admin.convite add constraint convite_motivo_moderacao_caractere
      check (motivo_moderacao is null
        or motivo_moderacao !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]');
  end if;
end
$$;

-- ───────────────────────── privilégios por coluna ─────────────────────────

revoke update on admin.convite from jnf_app;
grant update (id, email_norm, estado, criado_por, criado_em, aceito_em, revogado_em, origem, moderacao) on admin.convite to jnf_app;

-- ───────────────────────── a guarda de transição ─────────────────────────

create or replace function admin.guarda_moderacao_do_convite() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
begin
  -- Só papel da aplicação é limitado; a dona (migração, `security definer`) e o dono do banco passam.
  if current_user not in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
    return new;
  end if;

  if new.moderado_em is not null and (tg_op = 'INSERT' or new.moderado_em is distinct from old.moderado_em) then
    raise exception 'moderacao do convite so e escrita pela funcao do Admin' using errcode = '42501';
  end if;
  if new.moderado_por is not null and (tg_op = 'INSERT' or new.moderado_por is distinct from old.moderado_por) then
    raise exception 'moderacao do convite so e escrita pela funcao do Admin' using errcode = '42501';
  end if;
  if new.motivo_moderacao is not null and (tg_op = 'INSERT' or new.motivo_moderacao is distinct from old.motivo_moderacao) then
    raise exception 'moderacao do convite so e escrita pela funcao do Admin' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    if (new.origem = 'admin' and new.moderacao = 'aprovada')
       or (new.origem = 'aberto' and new.moderacao = 'aguardando_email') then
      return new;
    end if;
    raise exception 'convite novo com origem e moderacao fora do permitido' using errcode = '42501';
  end if;

  if new.origem is not distinct from old.origem and new.moderacao is not distinct from old.moderacao
     and new.moderado_em is not distinct from old.moderado_em
     and new.moderado_por is not distinct from old.moderado_por
     and new.motivo_moderacao is not distinct from old.motivo_moderacao then
    return new;
  end if;

  -- Entrar (aceitar o link): a conta do cadastro aberto passa a esperar o Admin.
  if old.origem = 'aberto' and new.origem = 'aberto'
     and old.moderacao = 'aguardando_email' and new.moderacao = 'aguardando_admin'
     and new.estado in ('pendente', 'aceito') then
    return new;
  end if;

  -- Reabertura pelo Admin (reconvite): o convite do Admin é a aprovação (AD6-29).
  if old.estado = 'revogado' and new.estado = 'pendente'
     and new.origem = 'admin' and new.moderacao = 'aprovada' then
    return new;
  end if;

  raise exception 'transicao de moderacao do convite fora do permitido' using errcode = '42501';
end
$$;

revoke all on function admin.guarda_moderacao_do_convite() from public;
revoke all on function admin.guarda_moderacao_do_convite() from jnf_app, jnf_carga, jnf_assistente;

drop trigger if exists guarda_moderacao on admin.convite;
create trigger guarda_moderacao before insert or update on admin.convite
  for each row execute function admin.guarda_moderacao_do_convite();

-- ───────────────────────── a decisão do Admin ─────────────────────────

create or replace function admin.moderar_cadastro(p_sessao uuid, p_email_norm text, p_decisao text, p_motivo text) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_admin uuid;
  v_motivo text;
  v_conta record;
  v_convite record;
begin
  v_admin := acervo.exigir_admin_mfa(p_sessao);
  if v_admin is null then
    raise exception 'sessão sem segundo fator' using errcode = '42501';
  end if;

  if p_decisao is null or p_decisao not in ('aprovada', 'recusada') then
    raise exception 'decisão inválida' using errcode = '22023';
  end if;
  v_motivo := regexp_replace(coalesce(p_motivo, ''), '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g');
  if v_motivo ~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]' then
    raise exception 'motivo com caractere invisivel' using errcode = '22023';
  end if;
  v_motivo := normalize(v_motivo, nfc);
  if char_length(v_motivo) < 3 or char_length(v_motivo) > 1000 then
    raise exception 'motivo fora do tamanho' using errcode = '22023';
  end if;

  -- Mesma ordem de trava de `revogarConviteNucleo`: a conta primeiro, depois o convite (duas operações não se prendem uma à outra).
  select u.id, u.role into v_conta from auth."user" u where u.email = p_email_norm for update;

  select c.id, c.estado, c.moderacao into v_convite from admin.convite c where c.email_norm = p_email_norm for update;
  if not found then
    raise exception 'convite inexistente' using errcode = 'P0002';
  end if;
  if v_convite.moderacao is distinct from 'aguardando_admin' or v_convite.estado not in ('pendente', 'aceito') then
    raise exception 'convite fora da fila de moderacao' using errcode = '40001';
  end if;
  -- Aprovar ou recusar nunca alcança conta que não é de Estudante (nem Admin ganha acesso por aqui, nem perde).
  if found and v_conta.id is not null and v_conta.role is distinct from 'estudante' then
    raise exception 'conta do endereco nao e de estudante' using errcode = '22023';
  end if;
  if p_decisao = 'aprovada' and v_conta.id is null then
    raise exception 'conta do endereco nao e de estudante' using errcode = '22023';
  end if;

  if p_decisao = 'aprovada' then
    update admin.convite
       set moderacao = 'aprovada', moderado_em = now(), moderado_por = v_admin, motivo_moderacao = v_motivo
     where id = v_convite.id;
    return;
  end if;

  update admin.convite
     set moderacao = 'recusada', estado = 'revogado', revogado_em = now(),
         moderado_em = now(), moderado_por = v_admin, motivo_moderacao = v_motivo
   where id = v_convite.id;
  delete from auth.verification
   where identifier in ('sign-in-otp-' || p_email_norm, 'email-verification-otp-' || p_email_norm)
      or (value like '{"type":"magic-link"%' and value::jsonb ->> 'email' = p_email_norm);
  if v_conta.id is not null then
    delete from auth.session where user_id = v_conta.id;
  end if;
end
$$;

revoke all on function admin.moderar_cadastro(uuid, text, text, text) from public;
revoke all on function admin.moderar_cadastro(uuid, text, text, text) from jnf_carga, jnf_assistente;
grant execute on function admin.moderar_cadastro(uuid, text, text, text) to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se:
--   - `moderar_cadastro` não existe, não é `security definer`, não tem `search_path` fixo em pg_catalog, tem dono que é papel da aplicação, ou
--     alguém além do dono e de `jnf_app` (PUBLIC incluído) a executa, ou `jnf_app` tem mais que EXECUTE ou repasse;
--   - a guarda não existe, é `security definer` (perderia o `current_user`), não tem `search_path` fixo, tem dono da aplicação ou é executável por papel;
--   - o gatilho não existe, está desligado, ou não é `before insert or update` por linha;
--   - `jnf_app` tem `update` de tabela em `admin.convite` ou `update`/`references` em `moderado_em`, `moderado_por` ou `motivo_moderacao`, ou repasse;
--     `jnf_assistente`/`jnf_carga` alcançam `admin.convite`;
--   - uma linha existente ficou fora de `admin`/`aprovada`, ou os padrões de `origem` e `moderacao` mudaram.
do $$
declare
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  com_opcao text := 'select with grant option,insert with grant option,update with grant option,delete with grant option,'
    || 'truncate with grant option,references with grant option,trigger with grant option'
    || case when current_setting('server_version_num')::integer >= 170000 then ',maintain with grant option' else '' end;
  alvo record;
  p record;
  a record;
  tg record;
  funcao oid;
  papel text;
  coluna text;
  n integer;
  padrao text;
  tabela oid := 'admin.convite'::regclass;
begin
  for alvo in
    select * from (values
      ('admin.moderar_cadastro(uuid,text,text,text)', 'admin.moderar_cadastro', true, true),
      ('admin.guarda_moderacao_do_convite()', 'admin.guarda_moderacao_do_convite', false, false)
    ) as v (assinatura, nome, definer, executavel_pela_app)
  loop
    funcao := to_regprocedure(alvo.assinatura);
    if funcao is null then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s nao existe', alvo.nome);
    end if;
    select pr.prosecdef, pr.proconfig, pr.proowner into p from pg_proc pr where pr.oid = funcao;
    if p.proowner in ('jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s e dono da funcao %s', p.proowner::regrole, alvo.nome);
    end if;
    if p.prosecdef is distinct from alvo.definer then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: a funcao %s %s security definer', alvo.nome, case when alvo.definer then 'nao e' else 'e' end);
    end if;
    if p.proconfig is distinct from array['search_path=pg_catalog'] then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: a funcao %s nao tem search_path fixo em pg_catalog', alvo.nome);
    end if;
    for a in
      select x.grantee, x.privilege_type, x.is_grantable
        from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
       where pr.oid = funcao
    loop
      if a.grantee = 0 then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: o publico (PUBLIC) executa a funcao %s', alvo.nome);
      end if;
      if a.grantee <> p.proowner and not (alvo.executavel_pela_app and a.grantee = 'jnf_app'::regrole::oid) then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem privilegio na funcao %s', a.grantee::regrole, alvo.nome);
      end if;
      if a.grantee <> p.proowner and (a.is_grantable or a.privilege_type <> 'EXECUTE') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem mais que EXECUTE, ou o repasse, na funcao %s', a.grantee::regrole, alvo.nome);
      end if;
    end loop;
    foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
      if has_function_privilege(papel, funcao, 'execute') is distinct from (alvo.executavel_pela_app and papel = 'jnf_app') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s com execucao fora da matriz na funcao %s', papel, alvo.nome);
      end if;
    end loop;
  end loop;

  -- O gatilho.
  select t.tgenabled, t.tgtype, t.tgfoid into tg
    from pg_trigger t
   where t.tgrelid = tabela and t.tgname = 'guarda_moderacao' and not t.tgisinternal;
  if not found then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho guarda_moderacao nao existe em admin.convite';
  end if;
  if tg.tgenabled is distinct from 'O'::"char" then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho guarda_moderacao de admin.convite esta desligado';
  end if;
  -- tgtype: 1 por linha, 2 before, 4 insert, 16 update (8 delete e 64 instead/32 truncate fora).
  if (tg.tgtype & 1) = 0 or (tg.tgtype & 2) = 0 or (tg.tgtype & 4) = 0 or (tg.tgtype & 16) = 0 or (tg.tgtype & (8 | 32 | 64)) <> 0 then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho guarda_moderacao de admin.convite nao e before insert or update por linha';
  end if;
  if tg.tgfoid is distinct from to_regprocedure('admin.guarda_moderacao_do_convite()') then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho guarda_moderacao de admin.convite chama outra funcao';
  end if;

  -- Privilégios na tabela.
  foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
    if has_table_privilege(papel, tabela, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege(papel, tabela, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.convite, papel %s', papel);
    end if;
  end loop;
  if has_table_privilege('jnf_app', tabela, 'update') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.convite, papel jnf_app com update de tabela (so por coluna)';
  end if;
  -- `truncate` ignora gatilho e política de linha: a aplicação nunca o tem aqui (nem references, trigger ou maintain).
  if has_table_privilege('jnf_app', tabela, 'truncate,references,trigger' || manutencao)
     or has_any_column_privilege('jnf_app', tabela, 'references') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.convite, papel jnf_app com truncate, references, trigger ou manutencao';
  end if;
  foreach coluna in array array['moderado_em', 'moderado_por', 'motivo_moderacao'] loop
    if has_column_privilege('jnf_app', tabela, coluna, 'update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.convite, papel jnf_app escreve a coluna %s', coluna);
    end if;
  end loop;
  if has_table_privilege('jnf_app', tabela, com_opcao) then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.convite, papel jnf_app com repasse';
  end if;
  foreach coluna in array array['origem', 'moderacao', 'estado'] loop
    if not has_column_privilege('jnf_app', tabela, coluna, 'update') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.convite, papel jnf_app sem update na coluna %s', coluna);
    end if;
  end loop;

  -- As linhas existentes e os padrões.
  select count(*) into n from admin.convite where origem is distinct from 'admin' or moderacao is distinct from 'aprovada';
  if n <> 0 and not exists (select 1 from admin.convite where origem = 'aberto') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: convite existente fora de admin/aprovada sem origem aberto';
  end if;
  select pg_get_expr(d.adbin, d.adrelid) into padrao
    from pg_attrdef d join pg_attribute at on at.attrelid = d.adrelid and at.attnum = d.adnum
   where d.adrelid = tabela and at.attname = 'origem';
  if padrao is distinct from '''admin''::text' then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o padrao da coluna origem de admin.convite nao e admin';
  end if;
  select pg_get_expr(d.adbin, d.adrelid) into padrao
    from pg_attrdef d join pg_attribute at on at.attrelid = d.adrelid and at.attnum = d.adnum
   where d.adrelid = tabela and at.attname = 'moderacao';
  if padrao is distinct from '''aprovada''::text' then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o padrao da coluna moderacao de admin.convite nao e aprovada';
  end if;
end
$$;
