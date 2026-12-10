-- 0065 — Crédito opcional a quem propôs a Fonte (pedido do dono, 10/12/2026): "quando uma contribuição for aprovada e entrar no acervo, precisa ser
-- corretamente evidenciado o crédito do usuário que compartilhou". Decisão: crédito OPCIONAL com nome ESCOLHIDO (LGPD: publicar um nome é dado pessoal;
-- a pessoa decide, e retira quando quiser). O e-mail da conta nunca aparece.
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar extensão.
--
--   privado.credito_de_proposta              o nome que o Estudante pediu para o crédito, 1:1 com a Proposta; ausência de linha = anônimo.
--                                            Mora em `privado` (RLS forçada, `estudante_id` com cascata): o exportar da conta o inclui sozinho e apagar a conta o apaga.
--   admin.tarefa_de_ficha.de_proposta        a tarefa nasceu de uma Proposta (sobrevive à Proposta apagada: o crédito vira "um estudante", nunca some a origem)
--   admin.tarefa_de_ficha.fonte_id           o vínculo tarefa → ficha publicada; hoje nenhum fluxo o criava (a ficha entra por carga de arquivo)
--   admin.decidir_proposta_de_fonte(...)     refeita só para gravar `de_proposta`; mesmo contrato, mesmo dono, mesmos privilégios
--   admin.ligar_tarefa_de_ficha(...)         o Admin com segundo fator liga a tarefa à ficha; única porta que escreve `fonte_id`
--   acervo.credito_da_ficha(fonte)           a ÚNICA leitura pública do crédito: devolve (veio_de_proposta, nome) só de ficha visível e ligada
--
-- Como a leitura pública passa pela RLS FORÇADA sem abrir a tabela: a função (security definer) grava `app.credito_alvo` = id da Proposta; a política
-- `leitura_do_credito` só deixa ler a linha cujo id é esse valor E que tem tarefa ligada a uma ficha. Para `jnf_app` lendo direto, a subconsulta da tarefa
-- cai na política `so_admin` e volta vazia: a política nunca abre nada fora da função.
--
-- Privilégio: `jnf_app` lê, insere e apaga (retirar o crédito = apagar a linha; o Admin também apaga, pela política `admin_zera`); nunca atualiza.
-- Assistente e carga: nada. PUBLIC: nada.

-- ───────────────────────── o crédito ─────────────────────────

create table if not exists privado.credito_de_proposta (
  proposta_id uuid not null,
  estudante_id uuid not null,
  nome text not null,
  criada_em timestamptz not null default now(),
  constraint credito_de_proposta_pk primary key (proposta_id),
  constraint credito_de_proposta_proposta_fk foreign key (proposta_id) references privado.proposta_de_fonte (id) on delete cascade,
  constraint credito_de_proposta_estudante_fk foreign key (estudante_id) references auth."user" (id) on delete cascade,
  -- De 2 a 60 pontos de código, medidos depois de aparar o espaço do Unicode (o mesmo de `campos.ts`).
  constraint credito_de_proposta_tamanho check (char_length(regexp_replace(nome, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g')) between 2 and 60),
  -- Mesma lista de invisíveis e controles das Propostas; uma linha só (sem quebra).
  constraint credito_de_proposta_caractere check (
    nome !~ '[\x01-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]'),
  -- Nome, não canal: sem `@` (e-mail) e sem endereço (`://` ou `www.`), para o crédito não virar propaganda nem contato.
  constraint credito_de_proposta_sem_canal check (nome !~ '@' and nome !~* '(://|www\.)')
);

create index if not exists credito_de_proposta_estudante_idx on privado.credito_de_proposta (estudante_id);

alter table privado.credito_de_proposta enable row level security;
alter table privado.credito_de_proposta force row level security;

drop policy if exists dono_ve on privado.credito_de_proposta;
create policy dono_ve on privado.credito_de_proposta for select
  using (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid);

-- Só se grava o crédito da PRÓPRIA Proposta (a subconsulta roda sob a RLS de quem insere: só enxerga as dele).
drop policy if exists dono_envia on privado.credito_de_proposta;
create policy dono_envia on privado.credito_de_proposta for insert
  with check (
    estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid
    and exists (select 1 from privado.proposta_de_fonte p where p.id = credito_de_proposta.proposta_id)
  );

drop policy if exists dono_retira on privado.credito_de_proposta;
create policy dono_retira on privado.credito_de_proposta for delete
  using (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid);

drop policy if exists admin_le on privado.credito_de_proposta;
create policy admin_le on privado.credito_de_proposta for select
  using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null);

-- O Admin recusa um nome inadequado sem recusar a Fonte: apaga só o crédito pedido.
drop policy if exists admin_zera on privado.credito_de_proposta;
create policy admin_zera on privado.credito_de_proposta for delete
  using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null);

revoke all on privado.credito_de_proposta from public;
revoke all on privado.credito_de_proposta from jnf_app, jnf_carga, jnf_assistente;
grant select, insert, delete on privado.credito_de_proposta to jnf_app;

-- ───────────────────────── o vínculo tarefa → ficha ─────────────────────────

-- Toda tarefa que existe até aqui nasceu de uma Proposta: a única porta que cria `admin.tarefa_de_ficha` é a função de decisão (0056), que
-- sempre grava `proposta_id`. Se esse campo hoje é nulo, é porque a conta da pessoa foi apagada e a Proposta foi junto (`on delete set null`),
-- e a tarefa continua sendo de Proposta: sem marcá-la ela sumiria das tarefas a ligar e perderia o "proposta por um estudante" na ficha.
-- Por isso o preenchimento marca TODAS, e só na primeira aplicação (quando a coluna nasce): numa reaplicação, uma tarefa futura que não
-- venha de Proposta não é remarcada à força.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'admin' and table_name = 'tarefa_de_ficha' and column_name = 'de_proposta') then
    alter table admin.tarefa_de_ficha add column de_proposta boolean not null default false;
    update admin.tarefa_de_ficha set de_proposta = true;
    if exists (select 1 from admin.tarefa_de_ficha where not de_proposta) then
      raise exception '0065: tarefa de ficha antiga ficou sem a marca de Proposta' using errcode = '42501';
    end if;
  end if;
end
$$;
alter table admin.tarefa_de_ficha add column if not exists fonte_id uuid null;

do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'admin.tarefa_de_ficha'::regclass and conname = 'tarefa_de_ficha_fonte_fk') then
    -- Apagar a Fonte desliga a tarefa; a tarefa não some.
    alter table admin.tarefa_de_ficha
      add constraint tarefa_de_ficha_fonte_fk foreign key (fonte_id) references acervo.fonte (id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'admin.tarefa_de_ficha'::regclass and conname = 'tarefa_de_ficha_fonte_unica') then
    -- Uma ficha tem no máximo uma tarefa de origem.
    alter table admin.tarefa_de_ficha add constraint tarefa_de_ficha_fonte_unica unique (fonte_id);
  end if;
end
$$;

-- A leitura pública (só pela função `acervo.credito_da_ficha`): vem DEPOIS de `fonte_id` existir, porque a política olha a tarefa ligada.
drop policy if exists leitura_do_credito on privado.credito_de_proposta;
create policy leitura_do_credito on privado.credito_de_proposta for select
  using (
    proposta_id::text = nullif(current_setting('app.credito_alvo', true), '')
    and exists (
      select 1 from admin.tarefa_de_ficha t
       where t.proposta_id = credito_de_proposta.proposta_id and t.fonte_id is not null)
  );

-- ───────────────────────── a decisão, refeita só para marcar a origem ─────────────────────────

create or replace function admin.decidir_proposta_de_fonte(p_sessao uuid, p_proposta uuid, p_decisao text, p_motivo text) returns uuid
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_admin uuid;
  v_motivo text;
  v_proposta record;
  v_inseriu uuid;
  v_tarefa uuid;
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

  perform set_config('app.sessao_admin', p_sessao::text, true);

  select p.autor, p.titulo, p.edicao into v_proposta
    from privado.proposta_de_fonte p
   where p.id = p_proposta;
  if not found then
    raise exception 'proposta inexistente' using errcode = 'P0002';
  end if;

  insert into admin.decisao_de_proposta_de_fonte (proposta_id, decisao, motivo, por)
  values (p_proposta, p_decisao, v_motivo, v_admin)
  on conflict (proposta_id) do nothing
  returning proposta_id into v_inseriu;
  if v_inseriu is null then
    raise exception 'proposta já decidida' using errcode = '40001';
  end if;

  if p_decisao = 'aprovada' then
    insert into admin.tarefa_de_ficha (proposta_id, autor, titulo, edicao, de_proposta)
    values (p_proposta, v_proposta.autor, v_proposta.titulo, v_proposta.edicao, true)
    returning id into v_tarefa;
  end if;
  return v_tarefa;
end
$$;

revoke all on function admin.decidir_proposta_de_fonte(uuid, uuid, text, text) from public;
revoke all on function admin.decidir_proposta_de_fonte(uuid, uuid, text, text) from jnf_carga, jnf_assistente;
grant execute on function admin.decidir_proposta_de_fonte(uuid, uuid, text, text) to jnf_app;

-- ───────────────────────── ligar a tarefa à ficha ─────────────────────────

-- Erros: 42501 sem segundo fator · P0002 tarefa ou ficha inexistente · 40001 tarefa já ligada · 23505 a ficha já tem tarefa de origem.
create or replace function admin.ligar_tarefa_de_ficha(p_sessao uuid, p_tarefa uuid, p_fonte uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_admin uuid;
  v_liga integer;
begin
  v_admin := acervo.exigir_admin_mfa(p_sessao);
  if v_admin is null then
    raise exception 'sessão sem segundo fator' using errcode = '42501';
  end if;
  if not exists (select 1 from acervo.fonte f where f.id = p_fonte and f.tipo_texto = 'ficha') then
    raise exception 'ficha inexistente' using errcode = 'P0002';
  end if;
  if not exists (select 1 from admin.tarefa_de_ficha t where t.id = p_tarefa) then
    raise exception 'tarefa inexistente' using errcode = 'P0002';
  end if;
  update admin.tarefa_de_ficha set fonte_id = p_fonte where id = p_tarefa and fonte_id is null;
  get diagnostics v_liga = row_count;
  if v_liga = 0 then
    raise exception 'tarefa já ligada' using errcode = '40001';
  end if;
end
$$;

revoke all on function admin.ligar_tarefa_de_ficha(uuid, uuid, uuid) from public;
revoke all on function admin.ligar_tarefa_de_ficha(uuid, uuid, uuid) from jnf_carga, jnf_assistente;
grant execute on function admin.ligar_tarefa_de_ficha(uuid, uuid, uuid) to jnf_app;

-- ───────────────────────── a leitura pública do crédito ─────────────────────────

-- Devolve zero linhas quando a ficha não está visível ao Estudante (verificada ou revisada por IA, com o hash do conteúdo atual) ou não veio de Proposta.
-- Com linha: `nome` nulo = anônimo ("um estudante"); com valor = o nome que a pessoa escolheu.
create or replace function acervo.credito_da_ficha(p_fonte uuid) returns table (veio_de_proposta boolean, nome text)
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_tarefa record;
  v_nome text;
begin
  if p_fonte is null then
    return;
  end if;
  if not exists (
    select 1 from acervo.ficha f
     where f.fonte_id = p_fonte
       and (exists (select 1 from acervo.verificacao_ficha v where v.ficha_id = f.fonte_id and v.ficha_hash = f.conteudo_hash)
         or exists (select 1 from acervo.publicacao_ia_ficha i where i.ficha_id = f.fonte_id and i.ficha_hash = f.conteudo_hash))
  ) then
    return;
  end if;
  select t.proposta_id, t.de_proposta into v_tarefa from admin.tarefa_de_ficha t where t.fonte_id = p_fonte;
  if not found or not v_tarefa.de_proposta then
    return;
  end if;
  if v_tarefa.proposta_id is not null then
    perform set_config('app.credito_alvo', v_tarefa.proposta_id::text, true);
    select c.nome into v_nome from privado.credito_de_proposta c where c.proposta_id = v_tarefa.proposta_id;
    perform set_config('app.credito_alvo', '', true);
  end if;
  return query select true, v_nome;
end
$$;

revoke all on function acervo.credito_da_ficha(uuid) from public;
revoke all on function acervo.credito_da_ficha(uuid) from jnf_carga, jnf_assistente;
grant execute on function acervo.credito_da_ficha(uuid) to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se algo ficou fora do previsto acima:
--   - a tabela do crédito: RLS ligada e forçada, dona fora dos papéis da aplicação, PUBLIC sem nada, `jnf_app` com select/insert/delete e nunca update,
--     Assistente e carga sem nada, as seis políticas esperadas (e só elas), cascata nas duas chaves estrangeiras;
--   - as três funções: security definer, `search_path` fixo, dona fora dos papéis da aplicação, só `jnf_app` (e a dona) executa, sem repasse.
do $$
declare
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  t record;
  f record;
  a record;
  papel text;
  n integer;
  esperada record;
  tipo "char";
begin
  select c.oid, c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole::text as dono into t
    from pg_class c where c.relnamespace = 'privado'::regnamespace and c.relname = 'credito_de_proposta' and c.relkind = 'r';
  if not found then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: objeto privado.credito_de_proposta nao existe';
  end if;
  if not t.relrowsecurity or not t.relforcerowsecurity then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: objeto privado.credito_de_proposta sem RLS ligada e forcada';
  end if;
  if t.dono in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
    raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto privado.credito_de_proposta com dono %s (papel da aplicacao)', t.dono);
  end if;
  for a in select x.privilege_type from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x where c.oid = t.oid and x.grantee = 0 loop
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: objeto privado.credito_de_proposta, o publico (PUBLIC) tem privilegio';
  end loop;
  foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
    if has_table_privilege(papel, t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege(papel, t.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto privado.credito_de_proposta, papel %s', papel);
    end if;
  end loop;
  if not has_table_privilege('jnf_app', t.oid, 'select,insert,delete')
     or has_table_privilege('jnf_app', t.oid, 'update,truncate,references,trigger' || manutencao)
     or has_any_column_privilege('jnf_app', t.oid, 'update,references') then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: objeto privado.credito_de_proposta, papel jnf_app fora do previsto (select, insert, delete)';
  end if;

  for esperada in
    select * from (values
      ('dono_ve', 'r', false), ('dono_envia', 'a', false), ('dono_retira', 'd', false),
      ('admin_le', 'r', true), ('admin_zera', 'd', true), ('leitura_do_credito', 'r', false)
    ) as v (nome, comando, exige_mfa)
  loop
    select p.polcmd, pg_get_expr(p.polqual, p.polrelid) as usando into a
      from pg_policy p where p.polrelid = t.oid and p.polname = esperada.nome;
    if not found then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto privado.credito_de_proposta sem a politica %s', esperada.nome);
    end if;
    if a.polcmd is distinct from esperada.comando::"char" then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto privado.credito_de_proposta, politica %s com o comando errado', esperada.nome);
    end if;
    if esperada.exige_mfa and coalesce(a.usando, '') not like '%exigir_admin_mfa%' then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto privado.credito_de_proposta, politica %s sem exigir_admin_mfa', esperada.nome);
    end if;
  end loop;
  select count(*) into n from pg_policy p where p.polrelid = t.oid;
  if n <> 6 then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: privado.credito_de_proposta tem politica a mais ou a menos';
  end if;

  for esperada in
    select * from (values ('proposta_id', 'privado.proposta_de_fonte'), ('estudante_id', 'auth."user"')) as v (coluna, alvo)
  loop
    select k.confdeltype into tipo
      from pg_constraint k
      join pg_attribute at on at.attrelid = k.conrelid and at.attnum = any (k.conkey)
     where k.contype = 'f' and k.conrelid = t.oid and k.confrelid = esperada.alvo::regclass and at.attname = esperada.coluna;
    if tipo is distinct from 'c'::"char" then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto privado.credito_de_proposta, chave estrangeira de %s sem cascata', esperada.coluna);
    end if;
  end loop;

  for f in
    select * from (values
      ('admin.decidir_proposta_de_fonte(uuid,uuid,text,text)'),
      ('admin.ligar_tarefa_de_ficha(uuid,uuid,uuid)'),
      ('acervo.credito_da_ficha(uuid)')
    ) as v (assinatura)
  loop
    select pr.oid, pr.prosecdef, pr.proconfig, pr.proowner into a from pg_proc pr where pr.oid = to_regprocedure(f.assinatura);
    if not found then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto %s nao existe', f.assinatura);
    end if;
    if not a.prosecdef or a.proconfig is distinct from array['search_path=pg_catalog'] then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto %s sem security definer ou sem search_path fixo', f.assinatura);
    end if;
    if a.proowner in ('jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid) then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto %s com dono papel da aplicacao', f.assinatura);
    end if;
    foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
      if has_function_privilege(papel, a.oid, 'execute') is distinct from (papel = 'jnf_app') then
        raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto %s, papel %s com execucao fora da matriz', f.assinatura, papel);
      end if;
    end loop;
    if exists (
      select 1 from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
       where pr.oid = a.oid and (x.grantee = 0 or (x.grantee <> pr.proowner and (x.is_grantable or x.privilege_type <> 'EXECUTE')))) then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: objeto %s com PUBLIC, repasse ou mais que EXECUTE', f.assinatura);
    end if;
  end loop;
end
$$;

