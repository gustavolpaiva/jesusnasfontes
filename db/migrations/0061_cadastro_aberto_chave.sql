-- 0061 — Cadastro aberto: a CHAVE em banco, desligada por padrão e que falha fechada (plano 06-25; ABRE-01, ABRE-02, ABRE-03; AD6-09, AD6-10, AD6-11, AD6-25, AD6-43; D6-03).
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar extensão. Os tetos do cadastro (0063) e a moderação no convite (0062) são de outras migrações.
--
--   admin.cadastro_aberto_config      linha ÚNICA (`id boolean primary key default true check (id)`): `aberto` e `texto_juridico_liberado`, os dois FALSOS ao nascer
--   admin.cadastro_aberto_historico   append: uma linha por MUDANÇA da chave (`por`, `aberto`, `referencia_da_ordem`, `em`)
--   admin.cadastro_aberto()           boolean, `security definer`: só devolve verdadeiro com `aberto` E `texto_juridico_liberado`; FALHA FECHADA
--                                     (sem linha, leitura com erro de qualquer natureza ou liberação jurídica falsa: devolve FALSO)
--   admin.alterar_cadastro_aberto(p_sessao, p_aberto, p_referencia_da_ordem) returns void, `security definer`: a ÚNICA porta que muda `aberto`
--
-- DUAS CHAVES para ligar (D6-03): (1) o segundo fator do Admin, reexigido AQUI no banco (`acervo.exigir_admin_mfa`, 42501); (2) `texto_juridico_liberado`,
-- que é ato do DONO e NÃO TEM função nem privilégio de escrita para a aplicação (nem por coluna): o dono o vira por SQL dele, ou por migração própria,
-- depois da revisão jurídica. Um `update` manual do dono contorna o histórico POR DESENHO (risco 8): o histórico prova só o que passou pela função.
--
-- Erros: 42501 sem segundo fator (mensagem `sessão sem segundo fator`) · 42501 com a mensagem `texto_juridico_nao_liberado` ao ligar sem a liberação do dono
-- (a tela distingue do segundo fator, AD6-43) · 22023 ao ligar sem referência de 3 a 200 caracteres, ou com caractere invisível, ou `p_aberto` nulo.
-- Desligar é sempre possível (saída de emergência, AD6-25): aceita referência nula, mas uma referência dada precisa ser válida.
-- Pedir o estado em que a chave já está não muda nada e não grava histórico (uma linha por MUDANÇA).
--
-- Execução: só `jnf_app`. Dona: quem aplica a migração (nunca um papel da aplicação). `jnf_assistente`, `jnf_carga` e o PUBLIC não alcançam nada daqui.

create table if not exists admin.cadastro_aberto_config (
  id boolean not null default true,
  aberto boolean not null default false,
  texto_juridico_liberado boolean not null default false,
  alterado_em timestamptz null,
  por uuid null,
  constraint cadastro_aberto_config_pk primary key (id),
  constraint cadastro_aberto_config_unica check (id),
  -- Apagar a conta do Admin não apaga a chave: `por` fica nulo.
  constraint cadastro_aberto_config_por_fk foreign key (por) references auth."user" (id) on delete set null
);

create table if not exists admin.cadastro_aberto_historico (
  id uuid not null default gen_random_uuid(),
  aberto boolean not null,
  por uuid null,
  referencia_da_ordem text null,
  em timestamptz not null default now(),
  constraint cadastro_aberto_historico_pk primary key (id),
  -- Apagar a conta do Admin não apaga o registro da mudança: `por` fica nulo.
  constraint cadastro_aberto_historico_por_fk foreign key (por) references auth."user" (id) on delete set null,
  constraint cadastro_aberto_historico_referencia_tamanho check (
    referencia_da_ordem is null
    or char_length(btrim(referencia_da_ordem)) between 3 and 200),
  constraint cadastro_aberto_historico_referencia_caractere check (
    referencia_da_ordem is null
    or referencia_da_ordem !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]'),
  -- Ligar sempre carrega a referência da ordem; desligar pode não carregar (AD6-25).
  constraint cadastro_aberto_historico_ligar_com_referencia check (not aberto or referencia_da_ordem is not null)
);

-- A linha única nasce DESLIGADA e com o texto jurídico NÃO liberado. `on conflict do nothing`: reaplicar nunca devolve a `false` o que o dono mudou.
do $$
declare
  v_aberto boolean;
  v_liberado boolean;
begin
  if not exists (select 1 from admin.cadastro_aberto_config) then
    insert into admin.cadastro_aberto_config (id) values (true)
      on conflict (id) do nothing
      returning aberto, texto_juridico_liberado into v_aberto, v_liberado;
    if v_aberto is distinct from false or v_liberado is distinct from false then
      raise exception using errcode = '42501',
        message = 'privilegio fora da matriz: a linha unica de admin.cadastro_aberto_config nao nasceu desligada';
    end if;
  end if;
end
$$;

alter table admin.cadastro_aberto_config enable row level security;
alter table admin.cadastro_aberto_historico enable row level security;

-- A aplicação lê a configuração (o módulo da chave e a tela); a leitura de quem NÃO é Admin passa por `admin.cadastro_aberto()`.
drop policy if exists leitura on admin.cadastro_aberto_config;
create policy leitura on admin.cadastro_aberto_config for select to jnf_app using (true);

-- O histórico só o Admin com segundo fator lê.
drop policy if exists so_admin on admin.cadastro_aberto_historico;
create policy so_admin on admin.cadastro_aberto_historico for select to jnf_app
  using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null);

revoke all on admin.cadastro_aberto_config from public;
revoke all on admin.cadastro_aberto_config from jnf_app, jnf_carga, jnf_assistente;
revoke all on admin.cadastro_aberto_historico from public;
revoke all on admin.cadastro_aberto_historico from jnf_app, jnf_carga, jnf_assistente;
grant select on admin.cadastro_aberto_config to jnf_app;
grant select on admin.cadastro_aberto_historico to jnf_app;

-- ───────────────────────── a leitura que falha fechada ─────────────────────────

create or replace function admin.cadastro_aberto() returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_aberto boolean;
  v_liberado boolean;
begin
  select c.aberto, c.texto_juridico_liberado into v_aberto, v_liberado
    from admin.cadastro_aberto_config c
   where c.id;
  if not found then
    return false;
  end if;
  return coalesce(v_aberto, false) and coalesce(v_liberado, false);
exception when others then
  -- Falha fechada: nenhum erro de leitura (tabela ausente, permissão, linha corrompida) pode abrir o cadastro.
  return false;
end
$$;

revoke all on function admin.cadastro_aberto() from public;
revoke all on function admin.cadastro_aberto() from jnf_carga, jnf_assistente;
grant execute on function admin.cadastro_aberto() to jnf_app;

-- ───────────────────────── a alteração com duas chaves ─────────────────────────

create or replace function admin.alterar_cadastro_aberto(p_sessao uuid, p_aberto boolean, p_referencia_da_ordem text) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_admin uuid;
  v_ref text;
  v_atual boolean;
  v_liberado boolean;
begin
  v_admin := acervo.exigir_admin_mfa(p_sessao);
  if v_admin is null then
    raise exception 'sessão sem segundo fator' using errcode = '42501';
  end if;

  if p_aberto is null then
    raise exception 'estado inválido' using errcode = '22023';
  end if;

  -- Trava a linha única: duas alterações simultâneas se serializam e cada mudança vê o estado real.
  select c.aberto, c.texto_juridico_liberado into v_atual, v_liberado
    from admin.cadastro_aberto_config c
   where c.id
   for update;
  if not found then
    raise exception 'configuração do cadastro aberto ausente' using errcode = 'P0002';
  end if;

  -- Apara o espaço do Unicode e as quebras de linha das pontas (a mesma conta da 0059).
  v_ref := regexp_replace(coalesce(p_referencia_da_ordem, ''), '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g');
  if v_ref ~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]' then
    raise exception 'referencia com caractere invisivel' using errcode = '22023';
  end if;
  v_ref := normalize(v_ref, nfc);

  if p_aberto then
    -- A segunda chave é do dono: sem a liberação jurídica nem o Admin com segundo fator abre (D6-03).
    if v_liberado is distinct from true then
      raise exception 'texto_juridico_nao_liberado' using errcode = '42501';
    end if;
    if char_length(v_ref) < 3 or char_length(v_ref) > 200 then
      raise exception 'referencia da ordem fora do tamanho' using errcode = '22023';
    end if;
  else
    -- Desligar é a saída de emergência: referência nula (ou só espaço) vale; uma referência dada precisa caber.
    if v_ref = '' then
      v_ref := null;
    elsif char_length(v_ref) < 3 or char_length(v_ref) > 200 then
      raise exception 'referencia da ordem fora do tamanho' using errcode = '22023';
    end if;
  end if;

  -- Mesmo estado pedido: nada muda e nada se registra (uma linha por MUDANÇA).
  if v_atual is not distinct from p_aberto then
    return;
  end if;

  update admin.cadastro_aberto_config
     set aberto = p_aberto, alterado_em = now(), por = v_admin
   where id;
  insert into admin.cadastro_aberto_historico (aberto, por, referencia_da_ordem)
  values (p_aberto, v_admin, v_ref);
end
$$;

revoke all on function admin.alterar_cadastro_aberto(uuid, boolean, text) from public;
revoke all on function admin.alterar_cadastro_aberto(uuid, boolean, text) from jnf_carga, jnf_assistente;
grant execute on function admin.alterar_cadastro_aberto(uuid, boolean, text) to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se:
--   - uma das duas funções não existe, não é `security definer`, não tem `search_path` fixo em pg_catalog ou tem dono que é papel da aplicação;
--   - qualquer papel além do dono e de `jnf_app` (PUBLIC incluído) pode executá-las, ou `jnf_app` tem mais que EXECUTE ou repasse;
--   - uma das duas tabelas não tem RLS, tem dono da aplicação, ou o PUBLIC, `jnf_assistente` ou `jnf_carga` a alcança;
--   - `jnf_app` tem algo além de `select` nelas (nem em coluna, nem com repasse; inclui `texto_juridico_liberado`);
--   - faltam as políticas esperadas (só select; a do histórico chama `exigir_admin_mfa`) ou há política a mais;
--   - a linha única não existe, ou os padrões das colunas `aberto` e `texto_juridico_liberado` deixaram de ser falsos.
do $$
declare
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  com_opcao text := 'select with grant option,insert with grant option,update with grant option,delete with grant option,'
    || 'truncate with grant option,references with grant option,trigger with grant option'
    || case when current_setting('server_version_num')::integer >= 170000 then ',maintain with grant option' else '' end;
  alvo record;
  p record;
  a record;
  t record;
  pol record;
  funcao oid;
  papel text;
  n integer;
  padrao text;
begin
  -- As funções.
  for alvo in
    select * from (values
      ('admin.cadastro_aberto()', 'admin.cadastro_aberto'),
      ('admin.alterar_cadastro_aberto(uuid,boolean,text)', 'admin.alterar_cadastro_aberto')
    ) as v (assinatura, nome)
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
    if not p.prosecdef then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: a funcao %s nao e security definer', alvo.nome);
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
      if a.grantee <> p.proowner and a.grantee <> 'jnf_app'::regrole::oid then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem privilegio na funcao %s', a.grantee::regrole, alvo.nome);
      end if;
      if a.grantee <> p.proowner and (a.is_grantable or a.privilege_type <> 'EXECUTE') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem mais que EXECUTE, ou o repasse, na funcao %s', a.grantee::regrole, alvo.nome);
      end if;
    end loop;
    foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
      if has_function_privilege(papel, funcao, 'execute') is distinct from (papel = 'jnf_app') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s com execucao fora da matriz na funcao %s', papel, alvo.nome);
      end if;
    end loop;
  end loop;

  -- As tabelas e as políticas.
  for alvo in
    select * from (values
      ('cadastro_aberto_config', 'leitura', false),
      ('cadastro_aberto_historico', 'so_admin', true)
    ) as v (tabela, politica, exige_mfa)
  loop
    select c.oid, c.relrowsecurity, c.relowner::regrole::text as dono
      into t
      from pg_class c
     where c.relnamespace = 'admin'::regnamespace and c.relname = alvo.tabela and c.relkind = 'r';
    if not found then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s nao existe', alvo.tabela);
    end if;
    if not t.relrowsecurity then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s sem RLS ligada', alvo.tabela);
    end if;
    if t.dono in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s com dono %s (papel da aplicacao)', alvo.tabela, t.dono);
    end if;
    for a in
      select x.privilege_type from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
       where c.oid = t.oid and x.grantee = 0
    loop
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s, o publico (PUBLIC) tem privilegio', alvo.tabela);
    end loop;
    foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
      if has_table_privilege(papel, t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
         or has_any_column_privilege(papel, t.oid, 'select,insert,update,references') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto admin.%s, papel %s', alvo.tabela, papel);
      end if;
    end loop;
    -- `jnf_app`: só `select`, sem repasse; nada de escrita nem em coluna (a coluna `texto_juridico_liberado` inclusive).
    if not has_table_privilege('jnf_app', t.oid, 'select') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s, papel jnf_app sem select', alvo.tabela);
    end if;
    if has_table_privilege('jnf_app', t.oid, 'insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_app', t.oid, 'insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s, papel jnf_app escreve', alvo.tabela);
    end if;
    if has_table_privilege('jnf_app', t.oid, com_opcao) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s, papel jnf_app com repasse', alvo.tabela);
    end if;

    select p2.polcmd, pg_get_expr(p2.polqual, p2.polrelid) as usando
      into pol
      from pg_policy p2
     where p2.polrelid = t.oid and p2.polname = alvo.politica;
    if not found then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s sem a politica %s', alvo.tabela, alvo.politica);
    end if;
    if pol.polcmd is distinct from 'r'::"char" then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s, politica %s com o comando errado', alvo.tabela, alvo.politica);
    end if;
    if alvo.exige_mfa and coalesce(pol.usando, '') not like '%exigir_admin_mfa%' then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s, politica %s sem exigir_admin_mfa', alvo.tabela, alvo.politica);
    end if;
    select count(*) into n from pg_policy p3 where p3.polrelid = t.oid;
    if n <> 1 then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.%s com politica a mais ou a menos', alvo.tabela);
    end if;
  end loop;

  -- A linha única existe e os padrões das duas chaves continuam FALSOS (a ausência de linha também falha fechado, mas aqui acusa).
  select count(*) into n from admin.cadastro_aberto_config;
  if n <> 1 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: admin.cadastro_aberto_config sem a linha unica';
  end if;
  foreach papel in array array['aberto', 'texto_juridico_liberado'] loop
    select pg_get_expr(d.adbin, d.adrelid) into padrao
      from pg_attrdef d
      join pg_attribute at on at.attrelid = d.adrelid and at.attnum = d.adnum
     where d.adrelid = 'admin.cadastro_aberto_config'::regclass and at.attname = papel;
    if padrao is distinct from 'false' then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: o padrao da coluna %s de admin.cadastro_aberto_config nao e falso', papel);
    end if;
  end loop;
end
$$;
