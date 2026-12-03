-- 0050 — Acervo: o portão do gabarito NO BANCO (plano 04-23a; ASST-13; AD-07; T-04-63, T-04-65).
-- Idempotente. Sem segredo. Sem esquema novo (D-33) e sem extensão: a tabela mora em `acervo`, com o prefixo `assistente_`.
--
-- O dono decidiu que o Assistente só liga depois de passar no gabarito. A recusa é do BANCO, e não da tela: um atalho de código ou um segundo
-- painel não a contornam, porque o único caminho que liga é a função abaixo, e ela só liga com uma aprovação gravada para o MESMO motor, o
-- mesmo modelo e a mesma versão de instruções que o servidor informa. Desligar nunca exige nada.
--
--   acervo.assistente_aprovacao                 uma linha por (motor, modelo, versão de instruções) aprovado: só identificadores, hashes e
--                                               contagens (nenhum texto de pergunta, D-28); única no triplete; nenhum papel da aplicação a toca
--   acervo.assistente_registrar_aprovacao(...)  `security definer`; só a carga a executa; valida o formato; idempotente (a primeira
--                                               aprovação do triplete nunca é alterada); devolve true se gravou e false se já existia
--   acervo.assistente_definir_interruptor(sessao, ligado, motor, modelo, versao_instrucoes)
--                                               substitui a de dois argumentos (removida): liga só com aprovação do triplete; desliga sempre
--   acervo.assistente_desligar()                da 0044, NÃO muda: só desliga, nunca liga, sem sessão, só a carga a executa
--
-- A porta do interruptor:
--   - ordem das checagens (cada uma ANTES da seguinte, de modo que o pedido não aprende nada sobre o que vem depois): a prova da sessão de
--     Admin com segundo fator; a leitura confirmada; o valor do interruptor; e, SÓ se for ligar, os três campos e a aprovação;
--   - os campos do triplete vêm do SERVIDOR (do código e da configuração, nunca do navegador) e são ignorados ao desligar;
--   - privilégios: só o `jnf_app` executa a nova; a assinatura antiga é removida DEPOIS de os privilégios da nova estarem postos.
--
-- Códigos de erro de `assistente_definir_interruptor`:
--   42501  sessão sem segundo fator (vem ANTES de qualquer outra checagem)
--   0A000  transação fora de READ COMMITTED
--   22023  valor do interruptor nulo; ou LIGAR com algum dos três campos nulos
--   55000  a configuração não existe (só o dono do banco a apaga)
--   AP001  LIGAR sem aprovação do gabarito para este motor, modelo e versão de instruções (texto fixo: não repete o que o servidor informou)
-- Códigos de `assistente_registrar_aprovacao`: 22023 campo fora do formato (texto fixo por campo, nunca o valor recebido); 42501 para quem
-- não é a carga (nem chega a executar).
--
-- Formatos: motor `[a-z0-9-]{1,80}`; modelo ASCII visível de 1 a 200 caracteres (`@cf/zai-org/glm-4.7-flash`); versão de instruções,
-- hash de execução, hash dos critérios e identidade do Acervo, 64 hexadecimais minúsculos; commit dos critérios, 40 ou 64 hexadecimais
-- minúsculos; métricas, um objeto de até 32 chaves `[a-z][a-z0-9_]{0,59}` cujos valores são números de 0 a 10^12 (contagens; nenhum texto).
--
-- O limite honesto do desenho: o banco confia (1) no triplete que o SERVIDOR informa e (2) na CARGA, que registra a aprovação a partir do
-- repositório (o atestado `data/assistente-aprovacao.json`, plano 04-23b). A prova da execução do gabarito mora fora do repositório público
-- (D-28) e se confere por `execucao_sha256`: o banco não a refaz. Quem controla a carga controla quais aprovações existem; por isso só a carga
-- a executa e ninguém mais (nem o aplicativo, nem o Assistente) tem privilégio algum na tabela. O dono do banco (jnf_migra) pode, por desenho,
-- ler, apagar e escrever a tabela e a configuração: o portão não é defesa contra o dono do banco.
--
-- A 0044 não é reaplicada pelo executor de migrações (o livro `admin.migracao` confere o checksum e nunca roda de novo o que já foi aplicado).
-- Quem reaplicar a 0044 À MÃO ressuscita a assinatura antiga de dois argumentos, que liga sem portão; reaplicar esta migração a remove, e o
-- bloco final FALHA ALTO se ela existir (ou se existir qualquer outra assinatura da porta ou do registro).
--
-- Privilégio (matriz em tests/support/matriz-privilegios/assistente-aprovacao.ts): o bootstrap dá por padrão `select` ao `jnf_app`, DML ao
-- `jnf_carga` e `select` ao `jnf_assistente` em TODA tabela nova do `acervo`. Aqui os três perdem tudo e ninguém recebe nada.

-- ───────────────────────── a tabela ─────────────────────────

create table if not exists acervo.assistente_aprovacao (
  id uuid not null default gen_random_uuid(),
  motor text not null,
  modelo text not null,
  versao_instrucoes text not null,
  execucao_sha256 text not null,
  criterios_commit text not null,
  criterios_sha256 text not null,
  acervo_identidade text not null,
  metricas jsonb not null,
  aprovada_em timestamptz not null default now(),
  constraint assistente_aprovacao_pk primary key (id),
  constraint assistente_aprovacao_trio_unico unique (motor, modelo, versao_instrucoes),
  constraint assistente_aprovacao_motor_valido check (motor ~ '^[a-z0-9-]{1,80}$'),
  constraint assistente_aprovacao_modelo_valido check (modelo ~ '^[!-~]{1,200}$'),
  constraint assistente_aprovacao_versao_valida check (versao_instrucoes ~ '^[0-9a-f]{64}$'),
  constraint assistente_aprovacao_execucao_valida check (execucao_sha256 ~ '^[0-9a-f]{64}$'),
  constraint assistente_aprovacao_commit_valido check (criterios_commit ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  constraint assistente_aprovacao_criterios_validos check (criterios_sha256 ~ '^[0-9a-f]{64}$'),
  constraint assistente_aprovacao_acervo_valido check (acervo_identidade ~ '^[0-9a-f]{64}$'),
  constraint assistente_aprovacao_metricas_objeto check (jsonb_typeof(metricas) = 'object')
);

-- O bootstrap deu `select` ao app e ao Assistente e DML à carga: tudo sai, e ninguém volta (o registro é pela função).
revoke all on table acervo.assistente_aprovacao from public;
revoke all on table acervo.assistente_aprovacao from jnf_app, jnf_carga, jnf_assistente;

-- ───────────────────────── o registro da aprovação: só a carga ─────────────────────────

create or replace function acervo.assistente_registrar_aprovacao(
  p_motor text,
  p_modelo text,
  p_versao_instrucoes text,
  p_execucao_sha256 text,
  p_criterios_commit text,
  p_criterios_sha256 text,
  p_acervo_identidade text,
  p_metricas jsonb
) returns boolean
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_chave text;
  v_valor jsonb;
  v_n integer;
begin
  -- Texto fixo por campo: nunca o valor recebido (o que chega aqui nunca vai a mensagem de erro).
  if p_motor is null or p_motor !~ '^[a-z0-9-]{1,80}$' then
    raise exception 'aprovação: motor fora do formato' using errcode = '22023';
  end if;
  if p_modelo is null or p_modelo !~ '^[!-~]{1,200}$' then
    raise exception 'aprovação: modelo fora do formato' using errcode = '22023';
  end if;
  if p_versao_instrucoes is null or p_versao_instrucoes !~ '^[0-9a-f]{64}$' then
    raise exception 'aprovação: versão de instruções fora do formato' using errcode = '22023';
  end if;
  if p_execucao_sha256 is null or p_execucao_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'aprovação: hash da execução fora do formato' using errcode = '22023';
  end if;
  if p_criterios_commit is null or p_criterios_commit !~ '^([0-9a-f]{40}|[0-9a-f]{64})$' then
    raise exception 'aprovação: commit dos critérios fora do formato' using errcode = '22023';
  end if;
  if p_criterios_sha256 is null or p_criterios_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'aprovação: hash dos critérios fora do formato' using errcode = '22023';
  end if;
  if p_acervo_identidade is null or p_acervo_identidade !~ '^[0-9a-f]{64}$' then
    raise exception 'aprovação: identidade do Acervo fora do formato' using errcode = '22023';
  end if;
  if p_metricas is null or jsonb_typeof(p_metricas) <> 'object' then
    raise exception 'aprovação: métricas precisam ser um objeto' using errcode = '22023';
  end if;
  select count(*) into v_n from jsonb_object_keys(p_metricas);
  if v_n > 32 then
    raise exception 'aprovação: métricas demais' using errcode = '22023';
  end if;
  for v_chave, v_valor in select e.key, e.value from jsonb_each(p_metricas) e loop
    -- Só contagens: chave de formato fechado e valor numérico de 0 a 10^12 (nenhum texto pode entrar por aqui).
    if v_chave !~ '^[a-z][a-z0-9_]{0,59}$'
       or jsonb_typeof(v_valor) <> 'number'
       or (v_valor #>> '{}')::numeric < 0
       or (v_valor #>> '{}')::numeric > 1000000000000 then
      raise exception 'aprovação: métricas fora do formato (só contagens)' using errcode = '22023';
    end if;
  end loop;

  -- A primeira aprovação do triplete vale e nunca é alterada (nem duplicada, nem por corrida): quem repete recebe false.
  insert into acervo.assistente_aprovacao
    (motor, modelo, versao_instrucoes, execucao_sha256, criterios_commit, criterios_sha256, acervo_identidade, metricas)
  values
    (p_motor, p_modelo, p_versao_instrucoes, p_execucao_sha256, p_criterios_commit, p_criterios_sha256, p_acervo_identidade, p_metricas)
  on conflict (motor, modelo, versao_instrucoes) do nothing;
  get diagnostics v_n = row_count;
  return v_n = 1;
end
$$;

revoke all on function acervo.assistente_registrar_aprovacao(text, text, text, text, text, text, text, jsonb) from public;
revoke all on function acervo.assistente_registrar_aprovacao(text, text, text, text, text, text, text, jsonb) from jnf_app, jnf_carga, jnf_assistente;
grant execute on function acervo.assistente_registrar_aprovacao(text, text, text, text, text, text, text, jsonb) to jnf_carga;

-- ───────────────────────── o interruptor com portão ─────────────────────────

create or replace function acervo.assistente_definir_interruptor(
  p_sessao uuid,
  p_ligado boolean,
  p_motor text default null,
  p_modelo text default null,
  p_versao_instrucoes text default null
) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  -- A prova da sessão vem ANTES de qualquer outra checagem: quem não é Admin com segundo fator não aprende nada sobre o pedido, nem sobre
  -- os campos, nem sobre a existência de aprovação.
  if acervo.exigir_admin_mfa(p_sessao) is null then
    raise exception 'sessão sem segundo fator' using errcode = '42501';
  end if;
  perform acervo.exigir_leitura_confirmada();
  if p_ligado is null then
    raise exception 'o valor do interruptor é obrigatório' using errcode = '22023';
  end if;
  -- Só LIGAR passa pelo portão. Desligar não lê campo nem aprovação: nada pode impedir o corte (T-04-65).
  if p_ligado then
    if p_motor is null or p_modelo is null or p_versao_instrucoes is null then
      raise exception 'ligar exige o motor, o modelo e a versão de instruções' using errcode = '22023';
    end if;
    if not exists (
      select 1 from acervo.assistente_aprovacao a
       where a.motor = p_motor and a.modelo = p_modelo and a.versao_instrucoes = p_versao_instrucoes
    ) then
      -- Texto fixo: não repete o triplete informado.
      raise exception 'ligar exige uma aprovação do gabarito para este motor, modelo e versão de instruções' using errcode = 'AP001';
    end if;
  end if;
  update acervo.assistente_configuracao c set ligado = p_ligado where c.id = true;
  if not found then
    raise exception 'a configuração do Assistente não existe' using errcode = '55000';
  end if;
end
$$;

revoke all on function acervo.assistente_definir_interruptor(uuid, boolean, text, text, text) from public;
revoke all on function acervo.assistente_definir_interruptor(uuid, boolean, text, text, text) from jnf_app, jnf_carga, jnf_assistente;
grant execute on function acervo.assistente_definir_interruptor(uuid, boolean, text, text, text) to jnf_app;

-- A assinatura antiga liga sem portão: sai, depois de os privilégios da nova estarem postos (chamar com dois argumentos passa a resolver
-- para a nova, e ligar sem triplete é 22023; desligar com dois argumentos continua funcionando).
drop function if exists acervo.assistente_definir_interruptor(uuid, boolean);

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se algum privilégio, política, posse ou atributo de papel ficou fora
-- da matriz. Os privilégios contam também o que veio do papel PUBLIC e da posse.
--   - a tabela de aprovações: nenhum dos três papéis tem NENHUM privilégio (nem em coluna), sem política de linha, ninguém além do dono no ACL;
--   - o portão só vale se a configuração só muda pela função: nenhum papel da aplicação escreve em `assistente_configuracao`, nem em coluna;
--   - cada uma das três funções é `security definer`, de `search_path` fixo, de dono que não é papel da aplicação, e só o papel previsto a
--     executa, sem repasse; e existe UMA assinatura só da porta e do registro (a de dois argumentos não pode voltar);
--   - nenhum dos três papéis é membro de papel algum (`SET ROLE` alcança o que `has_*_privilege` não vê).
do $$
declare
  funcoes regprocedure[] := array[
    'acervo.assistente_definir_interruptor(uuid, boolean, text, text, text)'::regprocedure,
    'acervo.assistente_registrar_aprovacao(text, text, text, text, text, text, text, jsonb)'::regprocedure,
    'acervo.assistente_desligar()'::regprocedure];
  executores text[] := array['jnf_app', 'jnf_carga', 'jnf_carga'];
  papeis_da_aplicacao oid[] := array['jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid];
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  v_tabela regclass;
  v_config regclass;
  v_dono oid;
  r record;
  p record;
  a record;
  papel text;
  funcao regprocedure;
  nome text;
  i integer;
begin
  for r in
    select m.member::regrole::text as de, m.roleid::regrole::text as para
      from pg_auth_members m
     where m.member = any (papeis_da_aplicacao)
     order by 1, 2
  loop
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e membro do papel %s', r.de, r.para);
  end loop;

  v_tabela := to_regclass('acervo.assistente_aprovacao');
  v_config := to_regclass('acervo.assistente_configuracao');
  if v_tabela is null or v_config is null then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: tabela assistente_aprovacao ou assistente_configuracao ausente, nada foi verificado';
  end if;

  -- A tabela de aprovações.
  select c.relowner into v_dono from pg_class c where c.oid = v_tabela;
  if v_dono = any (papeis_da_aplicacao) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: objeto assistente_aprovacao, papel %s e dono da tabela', v_dono::regrole::text);
  end if;
  foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
    if has_table_privilege(papel, v_tabela, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege(papel, v_tabela, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto assistente_aprovacao, papel %s', papel);
    end if;
  end loop;
  for r in
    select case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end as quem, x.grantee
      from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
     where c.oid = v_tabela
    union
    select case when x.grantee = 0 then 'PUBLIC' else x.grantee::regrole::text end, x.grantee
      from pg_attribute at, aclexplode(at.attacl) x
     where at.attrelid = v_tabela and at.attnum > 0 and not at.attisdropped and at.attacl is not null
    order by 1
  loop
    if r.grantee <> v_dono then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela assistente_aprovacao concedida a %s', r.quem);
    end if;
  end loop;
  if exists (select 1 from pg_class c where c.oid = v_tabela and (c.relrowsecurity or c.relforcerowsecurity))
     or exists (select 1 from pg_policy po where po.polrelid = v_tabela) then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: tabela assistente_aprovacao com politica de linha (o isolamento desta tabela e por concessao)';
  end if;

  -- A configuração só muda pela função: o portão não vale nada se um papel da aplicação escreve `ligado` direto.
  foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
    if has_table_privilege(papel, v_config, 'insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege(papel, v_config, 'insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto assistente_configuracao, papel %s escreve a configuracao direto (o portao do gabarito so vale se so a funcao liga)', papel);
    end if;
  end loop;

  -- Uma assinatura só da porta e do registro: a antiga, de dois argumentos, liga sem portão.
  foreach nome in array array['assistente_definir_interruptor', 'assistente_registrar_aprovacao'] loop
    if (select count(*) from pg_proc pr where pr.pronamespace = 'acervo'::regnamespace and pr.proname = nome) <> 1 then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: a funcao %s tem mais de uma assinatura (ou nenhuma); a antiga, sem portao, nao pode existir', nome);
    end if;
  end loop;

  -- As três funções: cada uma é executada só pelo papel previsto.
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
    if p.proowner = any (papeis_da_aplicacao) then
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
