-- 0044 — Acervo: o banco do controle de custo e de cota do Assistente (plano 03-56, D-26, D-33, D-37; base de ASST-09 e ASST-10).
-- Idempotente. Sem segredo. SEM criar esquema (D-33): as tabelas moram em `acervo`, com o prefixo `assistente_`.
--
-- Por que `acervo` e não um esquema `assistente` (D-26 pedia um): `privado`, `admin` e `auth` só dão `usage` ao `jnf_app`
-- (scripts/db/bootstrap-papeis.ts:15-21), e criar esquema ou mudar o bootstrap é ato do dono (D-33: "vira pendência do dono, nunca contorno"). O
-- isolamento é por CONCESSÃO por tabela, e o bloco do fim FALHA ALTO se algum privilégio ficou fora da matriz.
--
-- Nada roda até alguém configurar (D-26): interruptor DESLIGADO, cota diária 0, crédito mensal 0 e provedor INATIVO e sem limite conhecido (que vale
-- 0: limite nulo nunca é "sem limite"). Esta migração não liga nada, não cria tela, rota nem texto e não chama provedor algum.
--
--   assistente_configuracao        uma linha: o interruptor, a cota diária por Estudante e o crédito mensal (em unidades)
--   assistente_provedor            o que se sabe do provedor: ativo e os limites (pedidos por minuto e por dia, unidades por dia, concorrência)
--   assistente_provedor_estado     o disjuntor do provedor: fechado, aberto ou meio aberto, com as falhas seguidas e a reabertura
--   assistente_uso_janela          o livro de uso por provedor, dimensão (pedidos ou unidades) e janela (minuto, dia ou mês); a Cloudflare limita
--                                  em neurons por dia, e o custo em neurons de cada resposta é medição da Fase 4: por isso as duas dimensões
--   assistente_uso_estudante_dia   o uso de cada Estudante no dia (sem chave estrangeira para `auth`: a retenção da Fase 4 apaga por conta)
--   assistente_slot                a trava de concorrência: n vagas por provedor, cada uma ocupada até um instante
--   assistente_recusa              o registro de excedente: o pedido recusado, o provedor, o motivo e quando (sem texto de pergunta, D-26)
--
-- Privilégio (matriz em tests/support/matriz-privilegios/assistente.ts): o bootstrap dá por padrão `select` ao `jnf_app`, DML ao `jnf_carga` e
-- `select` ao `jnf_assistente` em TODA tabela nova do `acervo`. Aqui o aplicativo e a carga perdem tudo; o Assistente fica com `select` na
-- configuração e no provedor (que só mudam pelo dono e pelas funções abaixo) e com `select, insert, update` nas demais, NUNCA `delete`.
--
-- O interruptor tem duas portas, uma para cada direção (T-03-83):
--   acervo.assistente_definir_interruptor(sessao, ligado)   liga ou desliga; exige Admin com segundo fator; só o `jnf_app` a executa
--   acervo.assistente_desligar()                            só DESLIGA, nunca liga; devolve o valor ANTERIOR; só o `jnf_carga` a executa
-- A segunda existe para o script de operação (que roda como a carga) cortar o Assistente sem sessão de Admin e dizer se estava ligado.
--
-- Códigos de erro de `assistente_definir_interruptor`: 42501 sessão sem segundo fator (vem ANTES de qualquer outra checagem); 0A000 transação fora de
-- READ COMMITTED; 22023 valor nulo; 55000 a configuração não existe (só o dono do banco a apaga).
--
-- debt: limpeza das janelas de uso.
-- ADIADO: apagar as linhas antigas de `assistente_uso_janela`, `assistente_uso_estudante_dia` e `assistente_recusa` (sem `delete` para o papel; o
--         acúmulo é de uma linha por minuto de uso).
-- RAZÃO:  3 dependência — a retenção e o apagamento por conta são da Fase 4 (PRIV-03).
-- ONDE:   este comentário; plano 03-72 (pendências para a Fase 4).

-- ───────────────────────── tabelas ─────────────────────────

create table if not exists acervo.assistente_configuracao (
  id boolean not null default true,
  ligado boolean not null default false,
  cota_diaria_estudante integer not null default 0,
  credito_mensal_unidades bigint not null default 0,
  constraint assistente_configuracao_pk primary key (id),
  constraint assistente_configuracao_uma_linha check (id),
  constraint assistente_configuracao_cota_valida check (cota_diaria_estudante >= 0),
  constraint assistente_configuracao_credito_valido check (credito_mensal_unidades >= 0)
);

-- Limite nulo = desconhecido = vale 0 (nada passa). O limite de concorrência nasce em 3 e nunca é nulo.
create table if not exists acervo.assistente_provedor (
  id text not null,
  ativo boolean not null default false,
  limite_rpm integer,
  limite_rpd integer,
  limite_unidades_dia bigint,
  limite_concorrencia integer not null default 3,
  constraint assistente_provedor_pk primary key (id),
  constraint assistente_provedor_id_valido check (id ~ '^[a-z0-9-]{1,80}$'),
  constraint assistente_provedor_rpm_valido check (limite_rpm is null or limite_rpm >= 0),
  constraint assistente_provedor_rpd_valido check (limite_rpd is null or limite_rpd >= 0),
  constraint assistente_provedor_unidades_validas check (limite_unidades_dia is null or limite_unidades_dia >= 0),
  constraint assistente_provedor_concorrencia_valida check (limite_concorrencia >= 0)
);

create table if not exists acervo.assistente_provedor_estado (
  provedor text not null,
  estado text not null default 'fechado',
  falhas_seguidas integer not null default 0,
  aberto_ate timestamptz,
  reaberturas integer not null default 0,
  motivo text,
  constraint assistente_provedor_estado_pk primary key (provedor),
  constraint assistente_provedor_estado_provedor_fk foreign key (provedor) references acervo.assistente_provedor (id),
  constraint assistente_provedor_estado_valido check (estado in ('fechado', 'aberto', 'meio_aberto')),
  constraint assistente_provedor_estado_falhas_validas check (falhas_seguidas >= 0),
  constraint assistente_provedor_estado_reaberturas_validas check (reaberturas >= 0),
  constraint assistente_provedor_estado_motivo_curto check (motivo is null or char_length(motivo) <= 200)
);

create table if not exists acervo.assistente_uso_janela (
  provedor text not null,
  dimensao text not null,
  janela text not null,
  inicio timestamptz not null,
  usado bigint not null default 0,
  constraint assistente_uso_janela_pk primary key (provedor, dimensao, janela, inicio),
  constraint assistente_uso_janela_provedor_fk foreign key (provedor) references acervo.assistente_provedor (id),
  constraint assistente_uso_janela_dimensao_valida check (dimensao in ('pedidos', 'unidades')),
  constraint assistente_uso_janela_janela_valida check (janela in ('minuto', 'dia', 'mes')),
  constraint assistente_uso_janela_uso_valido check (usado >= 0)
);

-- Sem chave estrangeira para `auth` de propósito: o livro não pode impedir (nem depender de) o apagamento da conta, e o papel do Assistente nem
-- enxerga `auth`. O identificador do Estudante é só um número; nenhum texto de pergunta mora aqui (D-26).
create table if not exists acervo.assistente_uso_estudante_dia (
  estudante_id uuid not null,
  dia date not null,
  usado integer not null default 0,
  constraint assistente_uso_estudante_dia_pk primary key (estudante_id, dia),
  constraint assistente_uso_estudante_dia_uso_valido check (usado >= 0)
);

create table if not exists acervo.assistente_slot (
  provedor text not null,
  n smallint not null,
  ocupado_ate timestamptz,
  por uuid,
  constraint assistente_slot_pk primary key (provedor, n),
  constraint assistente_slot_provedor_fk foreign key (provedor) references acervo.assistente_provedor (id),
  constraint assistente_slot_n_valido check (n > 0)
);

create table if not exists acervo.assistente_recusa (
  id uuid not null default gen_random_uuid(),
  provedor text not null,
  motivo text not null,
  em timestamptz not null default now(),
  estudante_id uuid,
  constraint assistente_recusa_pk primary key (id),
  constraint assistente_recusa_provedor_fk foreign key (provedor) references acervo.assistente_provedor (id),
  constraint assistente_recusa_motivo_valido check (char_length(motivo) between 1 and 200)
);

-- ───────────────────────── valores iniciais (D-26: fechado por padrão) ─────────────────────────

-- `on conflict do nothing`, nunca `do update`: reaplicar a migração não desfaz o que o dono configurou depois.
insert into acervo.assistente_configuracao (id, ligado, cota_diaria_estudante, credito_mensal_unidades)
  values (true, false, 0, 0)
  on conflict do nothing;

insert into acervo.assistente_provedor (id, ativo)
  values ('cloudflare-workers-ai', false)
  on conflict do nothing;

insert into acervo.assistente_slot (provedor, n)
  select 'cloudflare-workers-ai', n::smallint from generate_series(1, 3) as n
  on conflict do nothing;

-- ───────────────────────── privilégios (revoga o padrão do bootstrap) ─────────────────────────

revoke all on acervo.assistente_configuracao, acervo.assistente_provedor, acervo.assistente_provedor_estado,
  acervo.assistente_uso_janela, acervo.assistente_uso_estudante_dia, acervo.assistente_slot, acervo.assistente_recusa
  from public;
revoke all on acervo.assistente_configuracao, acervo.assistente_provedor, acervo.assistente_provedor_estado,
  acervo.assistente_uso_janela, acervo.assistente_uso_estudante_dia, acervo.assistente_slot, acervo.assistente_recusa
  from jnf_app, jnf_carga, jnf_assistente;

grant select on acervo.assistente_configuracao, acervo.assistente_provedor to jnf_assistente;
grant select, insert, update on acervo.assistente_provedor_estado, acervo.assistente_uso_janela,
  acervo.assistente_uso_estudante_dia, acervo.assistente_slot, acervo.assistente_recusa to jnf_assistente;

-- ───────────────────────── o interruptor: duas portas, uma por direção ─────────────────────────

create or replace function acervo.assistente_definir_interruptor(p_sessao uuid, p_ligado boolean) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  -- A prova da sessão vem ANTES de qualquer outra checagem: quem não é Admin com segundo fator não aprende nada sobre o pedido.
  if acervo.exigir_admin_mfa(p_sessao) is null then
    raise exception 'sessão sem segundo fator' using errcode = '42501';
  end if;
  perform acervo.exigir_leitura_confirmada();
  if p_ligado is null then
    raise exception 'o valor do interruptor é obrigatório' using errcode = '22023';
  end if;
  update acervo.assistente_configuracao c set ligado = p_ligado where c.id = true;
  if not found then
    raise exception 'a configuração do Assistente não existe' using errcode = '55000';
  end if;
end
$$;

-- Só DESLIGA, nunca liga (T-03-83): a carga a usa para cortar o Assistente sem sessão de Admin. Devolve o valor ANTERIOR de `ligado`, lido sob a
-- trava da linha, para o script dizer se estava ligado; estando desligado, não escreve nada.
create or replace function acervo.assistente_desligar() returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_antes boolean;
begin
  select c.ligado into v_antes from acervo.assistente_configuracao c where c.id = true for update;
  if not found then
    raise exception 'a configuração do Assistente não existe' using errcode = '55000';
  end if;
  if v_antes then
    update acervo.assistente_configuracao c set ligado = false where c.id = true;
  end if;
  return v_antes;
end
$$;

revoke all on function acervo.assistente_definir_interruptor(uuid, boolean) from public;
revoke all on function acervo.assistente_definir_interruptor(uuid, boolean) from jnf_app, jnf_carga, jnf_assistente;
grant execute on function acervo.assistente_definir_interruptor(uuid, boolean) to jnf_app;

revoke all on function acervo.assistente_desligar() from public;
revoke all on function acervo.assistente_desligar() from jnf_app, jnf_carga, jnf_assistente;
grant execute on function acervo.assistente_desligar() to jnf_carga;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se algum privilégio, política, posse ou atributo de papel ficou fora da
-- matriz. Os privilégios contam também o que veio do papel PUBLIC e da posse. O escopo é de propósito só as sete tabelas e as duas funções deste
-- arquivo, mais o que o Assistente NÃO pode alcançar (D-30): outro plano do Assistente pode ter uma tabela `assistente_*` com outro desenho, e a
-- guarda permanente de tabela sem entrada é a matriz testada (tests/integration/mapa/privilegios.test.ts, que lê tests/support/matriz-privilegios).
--   - o aplicativo e a carga não têm NENHUM privilégio nas sete tabelas, nem em coluna;
--   - o Assistente lê a configuração e o provedor e nada além; nas outras cinco lê, insere e atualiza, e nunca apaga, esvazia, referencia nem cria gatilho;
--   - nenhuma das sete tem política de linha (o isolamento é por concessão: política ligada tiraria o acesso do Assistente em silêncio);
--   - o Assistente não tem uso nem criação nos esquemas `privado`, `admin` e `auth`, não cria objeto no `acervo` e não alcança nenhuma `mapa_*`;
--   - cada função é `security definer`, de `search_path` fixo, de dono que não é papel da aplicação, e só o papel previsto a executa, sem repasse;
--   - nenhum dos três papéis é dono do banco, do esquema, de tabela ou de função, nenhum tem atributo de papel que dispensa a matriz, nenhum tem
--     `WITH GRANT OPTION` e nenhum é membro de papel algum (`SET ROLE` alcança o que `has_*_privilege` não vê).
do $$
declare
  tabelas text[] := array['assistente_configuracao', 'assistente_provedor', 'assistente_provedor_estado', 'assistente_uso_janela',
                          'assistente_uso_estudante_dia', 'assistente_slot', 'assistente_recusa'];
  so_leitura text[] := array['assistente_configuracao', 'assistente_provedor'];
  funcoes regprocedure[] := array['acervo.assistente_definir_interruptor(uuid, boolean)'::regprocedure, 'acervo.assistente_desligar()'::regprocedure];
  executores text[] := array['jnf_app', 'jnf_carga'];
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  com_opcao text := 'select with grant option,insert with grant option,update with grant option,delete with grant option,'
    || 'truncate with grant option,references with grant option,trigger with grant option'
    || case when current_setting('server_version_num')::integer >= 170000 then ',maintain with grant option' else '' end;
  t record;
  r record;
  p record;
  a record;
  papel text;
  esquema text;
  dono regrole;
  funcao regprocedure;
  i integer;
begin
  -- Papéis alcançáveis: quem é membro de outro papel (mesmo sem herdar, basta `SET ROLE`) ganha os privilégios dele.
  for r in
    select m.member::regrole::text as de, m.roleid::regrole::text as para
      from pg_auth_members m
     where m.member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)
     order by 1, 2
  loop
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e membro do papel %s', r.de, r.para);
  end loop;

  -- Atributos de papel que dispensam toda a matriz.
  for r in
    select o.rolname, o.rolsuper, o.rolcreaterole, o.rolcreatedb, o.rolbypassrls, o.rolreplication
      from pg_roles o
     where o.rolname in ('jnf_app', 'jnf_carga', 'jnf_assistente')
     order by o.rolname
  loop
    if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s tem atributo de papel proibido (superusuario, criar papel, criar banco, ignorar politica de linha ou replicacao)', r.rolname);
    end if;
  end loop;

  select d.datdba::regrole into dono from pg_database d where d.datname = current_database();
  if dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: banco %s, papel %s e dono do banco', current_database(), dono);
  end if;

  select n.nspowner::regrole into dono from pg_namespace n where n.oid = 'acervo'::regnamespace;
  if dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: esquema acervo, papel %s e dono do esquema', dono);
  end if;

  -- D-30: o Assistente não alcança pessoa, administração nem o Mapa, e nenhum papel da aplicação cria objeto no `acervo`.
  foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
    if has_schema_privilege(papel, 'acervo', 'create') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: esquema acervo, papel %s cria objeto', papel);
    end if;
  end loop;
  foreach esquema in array array['privado', 'admin', 'auth'] loop
    if to_regnamespace(esquema) is not null and has_schema_privilege('jnf_assistente', esquema, 'usage,create') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: esquema %s, papel jnf_assistente com uso ou criacao', esquema);
    end if;
  end loop;
  for t in
    select cl.oid, cl.relname
      from pg_class cl
     where cl.relnamespace = 'acervo'::regnamespace and cl.relname like 'mapa\_%' and cl.relkind in ('r', 'p', 'v', 'm', 'f')
     order by cl.relname
  loop
    if has_table_privilege('jnf_assistente', t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_assistente', t.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, papel jnf_assistente (o Mapa e fechado ao Assistente, D-30)', t.relname);
    end if;
  end loop;

  -- As sete tabelas existem (a verificação não passa em silêncio por tabela ausente).
  if (select count(*) from pg_class cl
       where cl.relnamespace = 'acervo'::regnamespace and cl.relkind = 'r' and cl.relname = any (tabelas)) <> array_length(tabelas, 1) then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: tabela do controle de custo do Assistente ausente, nada foi verificado';
  end if;

  for t in
    select cl.oid, cl.relname, cl.relrowsecurity, cl.relforcerowsecurity, cl.relowner::regrole as dono
      from pg_class cl
     where cl.relnamespace = 'acervo'::regnamespace and cl.relkind = 'r' and cl.relname = any (tabelas)
     order by cl.relname
  loop
    if t.dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, papel %s e dono da tabela', t.relname, t.dono);
    end if;
    foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
      if has_table_privilege(papel, t.oid, com_opcao)
         or has_any_column_privilege(papel, t.oid,
              'select with grant option,insert with grant option,update with grant option,references with grant option') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel %s com opcao de repasse (grant option)', t.relname, papel);
      end if;
    end loop;

    -- Sem política de linha: o isolamento é por concessão, e política ligada (ou criada) muda quem lê sem aparecer na matriz.
    if t.relrowsecurity or t.relforcerowsecurity
       or exists (select 1 from pg_policy po where po.polrelid = t.oid) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s com politica de linha (o isolamento destas tabelas e por concessao)', t.relname);
    end if;

    -- O aplicativo e a carga não têm nada, nem em coluna.
    foreach papel in array array['jnf_app', 'jnf_carga'] loop
      if has_table_privilege(papel, t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
         or has_any_column_privilege(papel, t.oid, 'select,insert,update,references') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel %s', t.relname, papel);
      end if;
    end loop;

    -- O Assistente: o que a matriz diz, e nunca apagar, esvaziar, referenciar nem criar gatilho.
    if has_table_privilege('jnf_assistente', t.oid, 'delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_assistente', t.oid, 'references')
       or not has_table_privilege('jnf_assistente', t.oid, 'select') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, papel jnf_assistente', t.relname);
    end if;
    if t.relname = any (so_leitura) then
      if has_table_privilege('jnf_assistente', t.oid, 'insert,update')
         or has_any_column_privilege('jnf_assistente', t.oid, 'insert,update') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel jnf_assistente escreve onde so le', t.relname);
      end if;
    elsif not has_table_privilege('jnf_assistente', t.oid, 'insert') or not has_table_privilege('jnf_assistente', t.oid, 'update') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, papel jnf_assistente sem insert e update', t.relname);
    end if;
  end loop;

  -- As duas funções do interruptor: cada uma é executada só pelo papel previsto.
  for i in 1 .. array_length(funcoes, 1) loop
    funcao := funcoes[i];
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
      if a.grantee <> p.proowner and a.grantee <> executores[i]::regrole::oid then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem privilegio na funcao %s', a.grantee::regrole, funcao);
      end if;
      if a.grantee <> p.proowner and (a.is_grantable or a.privilege_type <> 'EXECUTE') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem mais que EXECUTE, ou o repasse, na funcao %s', a.grantee::regrole, funcao);
      end if;
    end loop;
    -- O que cada papel de fato alcança (inclui o que veio de papel de que é membro).
    foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
      if has_function_privilege(papel, funcao, 'execute') is distinct from (papel = executores[i]) then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s com execucao fora da matriz na funcao %s', papel, funcao);
      end if;
    end loop;
  end loop;
end
$$;
