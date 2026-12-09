-- 0063 — Cadastro aberto: a chave e os tetos de contas, impostos pelo banco (plano 06-28; ABRE-01, ABRE-07; AD6-14, AD6-23, AD6-24, AD6-41).
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar extensão. Uma função e um gatilho; nenhuma tabela nem coluna nova.
--
--   admin.limite_do_cadastro_aberto()   função do gatilho, `security invoker` (como a guarda da 0062: o que decide é `current_user`)
--   gatilho limite_do_cadastro_aberto   `before insert for each row when (new.origem = 'aberto')` em `admin.convite`
--
-- Ordem das recusas (a mais barata e a mais grave primeiro; a trava e as contagens por ÚLTIMO):
--   1. chave fechada (`admin.cadastro_aberto()` falso)            42501  `cadastro_aberto_fechado`
--   2. forma da linha: só `pendente`/`aguardando_email`           42501  (conta aberta nunca nasce aceita nem aprovada)
--   3. já existe usuário do endereço com papel diferente de `estudante`   42501  (cadastro aberto nunca toca Admin)
--   4. trava consultiva `cadastro_aberto_limite` (READ COMMITTED), depois as duas contagens:
--        50 convites `aberto` criados no dia de Brasília (America/Sao_Paulo)         P0001  `limite_do_cadastro_aberto`
--        200 em `aguardando_admin` ainda ativos (`pendente`/`aceito`)                P0001  `limite_do_cadastro_aberto`
--
-- Só papel da aplicação (`jnf_app`, `jnf_carga`, `jnf_assistente`) é limitado; a dona (migração, semente, `security definer`) passa, como na guarda
-- da 0062: o dono do banco já poderia desligar o gatilho, e os testes semeiam convites `aberto` como dono. [AUTO-DECISION] do plano 06-28.
-- O gatilho é BEFORE INSERT: roda ANTES do `on conflict do nothing`, então a chave fechada e o teto recusam também o e-mail que já tem convite
-- (AD6-24). Convite do Admin (`origem = 'admin'`) não dispara o gatilho: nem a chave nem os tetos o afetam (ABRE-08).
-- Os números (50 e 200) são PROVISÓRIOS (AD6-14): mudar exige nova migração. Mensagens fixas, sem endereço nem dado de terceiro (regra 18).
--
-- Privilégio: a função do gatilho não tem `execute` para ninguém da aplicação (o disparo dispensa). Dona: quem aplica a migração.

create or replace function admin.limite_do_cadastro_aberto() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_papel text;
  v_inicio_do_dia timestamptz;
  v_do_dia integer;
  v_na_fila integer;
begin
  if current_user not in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
    return new;
  end if;

  -- Só vale em READ COMMITTED (mesma decisão da 0057): em nível mais alto o retrato é anterior à espera pela trava e a contagem erraria.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception using errcode = '0A000',
      message = 'limite do cadastro aberto: esta escrita exige READ COMMITTED';
  end if;

  if not admin.cadastro_aberto() then
    raise exception using errcode = '42501', message = 'cadastro_aberto_fechado';
  end if;

  if new.estado is distinct from 'pendente' or new.moderacao is distinct from 'aguardando_email' then
    raise exception using errcode = '42501', message = 'convite do cadastro aberto nasce pendente e aguardando_email';
  end if;

  select u.role into v_papel from auth."user" u where u.email = new.email_norm;
  if found and v_papel is distinct from 'estudante' then
    raise exception using errcode = '42501', message = 'cadastro aberto nao alcanca conta que nao e de estudante';
  end if;

  perform pg_advisory_xact_lock(hashtext('cadastro_aberto_limite'), 0);

  v_inicio_do_dia := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  select count(*)::integer into v_do_dia
    from admin.convite c where c.origem = 'aberto' and c.criado_em >= v_inicio_do_dia;
  if v_do_dia >= 50 then
    raise exception using errcode = 'P0001', constraint = 'limite_do_cadastro_aberto',
      message = 'limite do cadastro aberto atingido';
  end if;
  select count(*)::integer into v_na_fila
    from admin.convite c
   where c.origem = 'aberto' and c.moderacao = 'aguardando_admin' and c.estado in ('pendente', 'aceito');
  if v_na_fila >= 200 then
    raise exception using errcode = 'P0001', constraint = 'limite_do_cadastro_aberto',
      message = 'limite do cadastro aberto atingido';
  end if;
  return new;
end
$$;

revoke all on function admin.limite_do_cadastro_aberto() from public;
revoke all on function admin.limite_do_cadastro_aberto() from jnf_app, jnf_carga, jnf_assistente;

drop trigger if exists limite_do_cadastro_aberto on admin.convite;
create trigger limite_do_cadastro_aberto before insert on admin.convite
  for each row when (new.origem = 'aberto') execute function admin.limite_do_cadastro_aberto();

-- ───────────────────── o teto da fila também na confirmação do e-mail (06-47.1) ─────────────────────
-- O teto de 200 em `aguardando_admin` só era conferido no INSERT: com 199 na fila e 2 esperando o e-mail, as duas confirmações (transição
-- `aguardando_email` → `aguardando_admin`, que a guarda da 0062 permite à aplicação) levavam a fila a 201. Aqui a MESMA trava consultiva e a MESMA
-- contagem valem na transição, em READ COMMITTED (cada contagem enxerga o que a confirmação anterior já confirmou). A recusa é P0001 com o
-- mesmo `constraint`; o convite fica em `aguardando_email` e o módulo traduz por SQLSTATE sem mudar a resposta ao visitante (ABRE-06).
-- Só a transição PARA a fila dispara (`when`); moderar (sai da fila) e demais updates não pagam a trava. A dona passa, como no INSERT.

create or replace function admin.limite_da_fila_do_cadastro_aberto() returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  v_na_fila integer;
begin
  if current_user not in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
    return new;
  end if;

  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception using errcode = '0A000',
      message = 'limite do cadastro aberto: esta escrita exige READ COMMITTED';
  end if;

  perform pg_advisory_xact_lock(hashtext('cadastro_aberto_limite'), 0);

  select count(*)::integer into v_na_fila
    from admin.convite c
   where c.origem = 'aberto' and c.moderacao = 'aguardando_admin' and c.estado in ('pendente', 'aceito');
  if v_na_fila >= 200 then
    raise exception using errcode = 'P0001', constraint = 'limite_do_cadastro_aberto',
      message = 'limite do cadastro aberto atingido';
  end if;
  return new;
end
$$;

revoke all on function admin.limite_da_fila_do_cadastro_aberto() from public;
revoke all on function admin.limite_da_fila_do_cadastro_aberto() from jnf_app, jnf_carga, jnf_assistente;

drop trigger if exists limite_da_fila_do_cadastro_aberto on admin.convite;
create trigger limite_da_fila_do_cadastro_aberto before update on admin.convite
  for each row when (old.moderacao is distinct from 'aguardando_admin' and new.moderacao = 'aguardando_admin' and new.origem = 'aberto')
  execute function admin.limite_da_fila_do_cadastro_aberto();

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor de dado, se:
--   - a função não existe, é `security definer`, não fixa `search_path = pg_catalog`, tem dona da aplicação, ou alguém além da dona (PUBLIC
--     incluído) a executa;
--   - o gatilho não existe, está desligado, não é `before insert for each row`, não tem a condição `origem = 'aberto'` ou chama outra função.
do $$
declare
  p record;
  a record;
  tg record;
  funcao oid := to_regprocedure('admin.limite_do_cadastro_aberto()');
  papel text;
  def text;
begin
  if funcao is null then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: objeto admin.limite_do_cadastro_aberto nao existe';
  end if;
  select pr.prosecdef, pr.proconfig, pr.proowner into p from pg_proc pr where pr.oid = funcao;
  if p.proowner in ('jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e dono da funcao admin.limite_do_cadastro_aberto', p.proowner::regrole);
  end if;
  if p.prosecdef then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: a funcao admin.limite_do_cadastro_aberto e security definer (perderia o current_user)';
  end if;
  if p.proconfig is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: a funcao admin.limite_do_cadastro_aberto nao tem search_path fixo em pg_catalog';
  end if;
  for a in
    select x.grantee from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x where pr.oid = funcao
  loop
    if a.grantee = 0 then
      raise exception using errcode = '42501', message = 'privilegio fora da matriz: o publico (PUBLIC) executa a funcao admin.limite_do_cadastro_aberto';
    end if;
    if a.grantee <> p.proowner then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s tem privilegio na funcao admin.limite_do_cadastro_aberto', a.grantee::regrole);
    end if;
  end loop;
  foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
    if has_function_privilege(papel, funcao, 'execute') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s executa a funcao admin.limite_do_cadastro_aberto', papel);
    end if;
  end loop;

  select t.oid, t.tgenabled, t.tgtype, t.tgfoid into tg
    from pg_trigger t
   where t.tgrelid = 'admin.convite'::regclass and t.tgname = 'limite_do_cadastro_aberto' and not t.tgisinternal;
  if not found then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_do_cadastro_aberto nao existe em admin.convite';
  end if;
  if tg.tgenabled is distinct from 'O'::"char" then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_do_cadastro_aberto de admin.convite esta desligado';
  end if;
  -- tgtype: 1 por linha, 2 antes, 4 insert (e nenhum outro evento).
  if tg.tgtype is distinct from 7 then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_do_cadastro_aberto de admin.convite nao e before insert for each row';
  end if;
  if tg.tgfoid is distinct from funcao then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_do_cadastro_aberto de admin.convite chama outra funcao';
  end if;
  def := pg_get_triggerdef(tg.oid);
  if def !~ 'WHEN \(\(?new\.origem = ''aberto''::text\)?\)' then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_do_cadastro_aberto de admin.convite perdeu a condicao origem = aberto';
  end if;

  -- O teto da fila na transição (06-47.1): mesma forma de verificação, para a função e o gatilho `before update` da fila.
  funcao := to_regprocedure('admin.limite_da_fila_do_cadastro_aberto()');
  if funcao is null then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: objeto admin.limite_da_fila_do_cadastro_aberto nao existe';
  end if;
  select pr.prosecdef, pr.proconfig, pr.proowner into p from pg_proc pr where pr.oid = funcao;
  if p.proowner in ('jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e dono da funcao admin.limite_da_fila_do_cadastro_aberto', p.proowner::regrole);
  end if;
  if p.prosecdef then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: a funcao admin.limite_da_fila_do_cadastro_aberto e security definer (perderia o current_user)';
  end if;
  if p.proconfig is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: a funcao admin.limite_da_fila_do_cadastro_aberto nao tem search_path fixo em pg_catalog';
  end if;
  for a in
    select x.grantee from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x where pr.oid = funcao
  loop
    if a.grantee = 0 then
      raise exception using errcode = '42501', message = 'privilegio fora da matriz: o publico (PUBLIC) executa a funcao admin.limite_da_fila_do_cadastro_aberto';
    end if;
    if a.grantee <> p.proowner then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s tem privilegio na funcao admin.limite_da_fila_do_cadastro_aberto', a.grantee::regrole);
    end if;
  end loop;
  foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
    if has_function_privilege(papel, funcao, 'execute') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s executa a funcao admin.limite_da_fila_do_cadastro_aberto', papel);
    end if;
  end loop;

  select t.oid, t.tgenabled, t.tgtype, t.tgfoid into tg
    from pg_trigger t
   where t.tgrelid = 'admin.convite'::regclass and t.tgname = 'limite_da_fila_do_cadastro_aberto' and not t.tgisinternal;
  if not found then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_da_fila_do_cadastro_aberto nao existe em admin.convite';
  end if;
  if tg.tgenabled is distinct from 'O'::"char" then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_da_fila_do_cadastro_aberto de admin.convite esta desligado';
  end if;
  -- tgtype: 1 por linha, 2 antes, 16 update (e nenhum outro evento).
  if tg.tgtype is distinct from 19 then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_da_fila_do_cadastro_aberto de admin.convite nao e before update for each row';
  end if;
  if tg.tgfoid is distinct from funcao then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_da_fila_do_cadastro_aberto de admin.convite chama outra funcao';
  end if;
  def := pg_get_triggerdef(tg.oid);
  if def !~ 'aguardando_admin' or def !~ 'origem = ''aberto''' then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: o gatilho limite_da_fila_do_cadastro_aberto de admin.convite perdeu a condicao de transicao para a fila';
  end if;
end
$$;
