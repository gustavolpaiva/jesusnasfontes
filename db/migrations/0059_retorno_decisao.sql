-- 0059 — Retorno do Estudante: a decisão do Admin com segundo fator (plano 06-05; RET-05, RET-06, RET-08; AD6-01, AD6-03).
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar extensão. O limite de pendentes é de outra migração (0060).
--
--   admin.decisao_de_retorno   a decisão (acatado ou recusado, com motivo); "pendente" é a AUSÊNCIA de linha; só a função abaixo escreve
--   admin.decidir_retorno(p_sessao, p_retorno, p_decisao, p_motivo) returns void
--     A ÚNICA porta que grava a decisão (molde da 0056: `security definer`, `search_path` fixo, segundo fator reexigido DENTRO do banco).
--     Acatar NÃO cria tarefa, demanda nem nada fora da decisão: a função só escreve em `admin.decisao_de_retorno`.
--   Erros: 42501 sem segundo fator · 22023 decisão ou motivo inválido · P0002 retorno inexistente · 40001 já decidido.
--   Execução: só `jnf_app`. Dona: quem aplica a migração (nunca um papel da aplicação).
--
-- O Estudante lê a decisão do PRÓPRIO retorno (`dono_ve`); a coluna `por` (quem decidiu) nunca chega a ele pela leitura do módulo (06-11).

create table if not exists admin.decisao_de_retorno (
  retorno_id uuid not null,
  decisao text not null,
  motivo text not null,
  decidido_em timestamptz not null default now(),
  por uuid null,
  constraint decisao_de_retorno_pk primary key (retorno_id),
  constraint decisao_de_retorno_retorno_fk foreign key (retorno_id)
    references privado.retorno (id) on delete cascade,
  -- Apagar a conta do Admin não apaga a decisão: `por` fica nulo.
  constraint decisao_de_retorno_por_fk foreign key (por) references auth."user" (id) on delete set null,
  constraint decisao_de_retorno_valida check (decisao in ('acatado', 'recusado')),
  constraint decisao_de_retorno_motivo_tamanho check (char_length(normalize(regexp_replace(motivo, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g'), nfc)) between 3 and 1000),
  constraint decisao_de_retorno_motivo_caractere check (motivo !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]')
);

alter table admin.decisao_de_retorno enable row level security;

drop policy if exists so_admin on admin.decisao_de_retorno;
create policy so_admin on admin.decisao_de_retorno for select to jnf_app
  using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null);

-- O Estudante vê a decisão do PRÓPRIO retorno: a subconsulta roda sob a RLS (forçada) de quem lê, então só enxerga os que são dele.
drop policy if exists dono_ve on admin.decisao_de_retorno;
create policy dono_ve on admin.decisao_de_retorno for select to jnf_app
  using (exists (
    select 1 from privado.retorno r
     where r.id = decisao_de_retorno.retorno_id));

revoke all on admin.decisao_de_retorno from public;
revoke all on admin.decisao_de_retorno from jnf_app, jnf_carga, jnf_assistente;
grant select on admin.decisao_de_retorno to jnf_app;

create or replace function admin.decidir_retorno(p_sessao uuid, p_retorno uuid, p_decisao text, p_motivo text) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_admin uuid;
  v_motivo text;
  v_existe boolean;
  v_inseriu uuid;
begin
  v_admin := acervo.exigir_admin_mfa(p_sessao);
  if v_admin is null then
    raise exception 'sessão sem segundo fator' using errcode = '42501';
  end if;

  if p_decisao is null or p_decisao not in ('acatado', 'recusado') then
    raise exception 'decisão inválida' using errcode = '22023';
  end if;
  -- Apara o espaço do Unicode e as quebras de linha das pontas (a mesma conta da 0056).
  v_motivo := regexp_replace(coalesce(p_motivo, ''), '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g');
  if v_motivo ~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]' then
    raise exception 'motivo com caractere invisivel' using errcode = '22023';
  end if;
  v_motivo := normalize(v_motivo, nfc);
  if char_length(v_motivo) < 3 or char_length(v_motivo) > 1000 then
    raise exception 'motivo fora do tamanho' using errcode = '22023';
  end if;

  -- O retorno mora sob RLS FORÇADA: a dona da função só o lê com a política do Admin, que a sessão acabou de provar.
  perform set_config('app.sessao_admin', p_sessao::text, true);

  select true into v_existe from privado.retorno r where r.id = p_retorno;
  if v_existe is null then
    raise exception 'retorno inexistente' using errcode = 'P0002';
  end if;

  insert into admin.decisao_de_retorno (retorno_id, decisao, motivo, por)
  values (p_retorno, p_decisao, v_motivo, v_admin)
  on conflict (retorno_id) do nothing
  returning retorno_id into v_inseriu;
  if v_inseriu is null then
    raise exception 'retorno já decidido' using errcode = '40001';
  end if;
end
$$;

revoke all on function admin.decidir_retorno(uuid, uuid, text, text) from public;
revoke all on function admin.decidir_retorno(uuid, uuid, text, text) from jnf_carga, jnf_assistente;
grant execute on function admin.decidir_retorno(uuid, uuid, text, text) to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se:
--   - a função não existe, não é `security definer`, não tem `search_path` fixo em pg_catalog ou tem dono que é papel da aplicação;
--   - qualquer papel além do dono e de `jnf_app` (PUBLIC incluído) pode executá-la, ou `jnf_app` tem mais que EXECUTE ou repasse;
--   - a tabela de decisão não tem RLS, tem dono da aplicação, ou o PUBLIC, `jnf_assistente` ou `jnf_carga` a alcança;
--   - `jnf_app` tem algo além de `select` na decisão (nem em coluna, nem com repasse);
--   - faltam as políticas `so_admin` e `dono_ve` (só select) ou a do Admin não chama `exigir_admin_mfa`.
do $$
declare
  funcao oid := to_regprocedure('admin.decidir_retorno(uuid,uuid,text,text)');
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  com_opcao text := 'select with grant option,insert with grant option,update with grant option,delete with grant option,'
    || 'truncate with grant option,references with grant option,trigger with grant option'
    || case when current_setting('server_version_num')::integer >= 170000 then ',maintain with grant option' else '' end;
  p record;
  a record;
  t record;
  pol record;
  esperada record;
  papel text;
  n integer;
begin
  if funcao is null then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.decidir_retorno nao existe';
  end if;
  select pr.prosecdef, pr.proconfig, pr.proowner into p from pg_proc pr where pr.oid = funcao;
  if p.proowner in ('jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e dono da funcao admin.decidir_retorno', p.proowner::regrole);
  end if;
  if not p.prosecdef then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: a funcao admin.decidir_retorno nao e security definer';
  end if;
  if p.proconfig is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: a funcao admin.decidir_retorno nao tem search_path fixo em pg_catalog';
  end if;
  for a in
    select x.grantee, x.privilege_type, x.is_grantable
      from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
     where pr.oid = funcao
  loop
    if a.grantee = 0 then
      raise exception using errcode = '42501',
        message = 'privilegio fora da matriz: o publico (PUBLIC) executa a funcao admin.decidir_retorno';
    end if;
    if a.grantee <> p.proowner and a.grantee <> 'jnf_app'::regrole::oid then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s tem privilegio na funcao admin.decidir_retorno', a.grantee::regrole);
    end if;
    if a.grantee <> p.proowner and (a.is_grantable or a.privilege_type <> 'EXECUTE') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s tem mais que EXECUTE, ou o repasse, na funcao admin.decidir_retorno', a.grantee::regrole);
    end if;
  end loop;
  foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
    if has_function_privilege(papel, funcao, 'execute') is distinct from (papel = 'jnf_app') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s com execucao fora da matriz na funcao admin.decidir_retorno', papel);
    end if;
  end loop;

  -- A tabela de decisão.
  select c.oid, c.relrowsecurity, c.relowner::regrole::text as dono
    into t
    from pg_class c
   where c.relnamespace = 'admin'::regnamespace and c.relname = 'decisao_de_retorno' and c.relkind = 'r';
  if not found then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.decisao_de_retorno nao existe';
  end if;
  if not t.relrowsecurity then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.decisao_de_retorno sem RLS ligada';
  end if;
  if t.dono in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: objeto admin.decisao_de_retorno com dono %s (papel da aplicacao)', t.dono);
  end if;
  for a in
    select x.privilege_type from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
     where c.oid = t.oid and x.grantee = 0
  loop
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.decisao_de_retorno, o publico (PUBLIC) tem privilegio';
  end loop;
  foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
    if has_table_privilege(papel, t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege(papel, t.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.decisao_de_retorno, papel %s', papel);
    end if;
  end loop;
  -- `jnf_app`: só `select`, sem repasse; nada de escrita nem em coluna.
  if not has_table_privilege('jnf_app', t.oid, 'select') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.decisao_de_retorno, papel jnf_app sem select';
  end if;
  if has_table_privilege('jnf_app', t.oid, 'insert,update,delete,truncate,references,trigger' || manutencao)
     or has_any_column_privilege('jnf_app', t.oid, 'insert,update,references') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.decisao_de_retorno, papel jnf_app escreve';
  end if;
  if has_table_privilege('jnf_app', t.oid, com_opcao) then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.decisao_de_retorno, papel jnf_app com repasse';
  end if;

  -- Políticas: exatamente as duas esperadas, ambas de leitura; a do Admin chama `exigir_admin_mfa`.
  for esperada in
    select * from (values ('so_admin', true), ('dono_ve', false)) as v (nome, exige_mfa)
  loop
    select p2.polcmd, pg_get_expr(p2.polqual, p2.polrelid) as usando
      into pol
      from pg_policy p2
     where p2.polrelid = t.oid and p2.polname = esperada.nome;
    if not found then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.decisao_de_retorno sem a politica %s', esperada.nome);
    end if;
    if pol.polcmd is distinct from 'r'::"char" then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.decisao_de_retorno, politica %s com o comando errado', esperada.nome);
    end if;
    if esperada.exige_mfa and coalesce(pol.usando, '') not like '%exigir_admin_mfa%' then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto admin.decisao_de_retorno, politica %s sem exigir_admin_mfa', esperada.nome);
    end if;
  end loop;
  select count(*) into n from pg_policy p3 where p3.polrelid = t.oid;
  if n <> 2 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.decisao_de_retorno com politica a mais ou a menos';
  end if;
end
$$;
