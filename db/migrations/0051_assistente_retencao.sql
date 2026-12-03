-- 0051 — Assistente: a retenção de 90 dias do dado pessoal e a limpeza da conta apagada (plano 04-21a; ASST-14, PRIV-03; AD-16, T-04-56).
-- Idempotente. Sem segredo. SEM tabela, SEM esquema, SEM extensão, SEM política e SEM privilégio novo em tabela: só três funções.
--
-- CUMPRE o ADIADO da 0044 ("limpeza das janelas de uso": apagar as linhas antigas de `assistente_uso_janela`, `assistente_uso_estudante_dia` e
-- `assistente_recusa`, porque o papel do Assistente não tem `delete`) e fecha a retenção do histórico da 0048 (o aplicativo só apaga a linha
-- DO PRÓPRIO Estudante, pela RLS; apagar o vencido de todos é o que falta). O papel do Assistente CONTINUA sem `delete` em qualquer tabela: quem
-- apaga é a função, e a função só é executável pelo aplicativo (que roda a rota de cron e a remoção da conta, plano 04-21b).
--
--   privado.apagar_perguntas_vencidas() returns bigint
--       apaga de `privado.assistente_pergunta` o que tem mais de 90 dias (`criada_em < now() - interval '90 days'`), para TODO Estudante, e devolve
--       quantas linhas apagou. A tabela tem RLS FORÇADA (a política `dono` vale até para o dono), e uma função de dono sem contexto enxerga zero
--       linhas. Contornar sem criar segunda política (o catálogo exige UMA, a `dono`) e sem `bypassrls` (nenhum papel da aplicação o tem, nem o
--       dono do banco aqui): a função percorre `auth."user"` (toda linha do histórico tem dono ali, a chave estrangeira é em cascata) e, para cada
--       Estudante, põe o MESMO contexto que `comEstudante` põe (`app.estudante_id`, só na transação) e apaga só as linhas vencidas dele. É o
--       único caminho; a política `dono` segue valendo para todo o resto. O contexto do chamador é guardado e DEVOLVIDO no fim.
--   acervo.assistente_apagar_vencidos() returns table (uso_estudante_dia, recusa, janela_minuto, janela_dia, janela_mes)
--       apaga de `assistente_uso_estudante_dia` o `dia` anterior a (hoje de São Paulo - 90) (o livro grava o dia de São Paulo), de `assistente_recusa`
--       o `em` anterior a `now() - 90 days`, e do livro de janelas as de minuto com mais de 2 dias, de dia com mais de 100 dias e de mês com mais de
--       400 dias (contados pelo `inicio`; bem além do que a cota consulta). Devolve as cinco contagens.
--   acervo.assistente_apagar_do_estudante(p_estudante_id uuid) returns table (uso_estudante_dia, recusa)
--       apaga TODAS as linhas desse id em `assistente_uso_estudante_dia` e `assistente_recusa` (o livro não tem chave estrangeira para `auth`, de
--       propósito: a conta apagada não leva o livro junto). Id nulo é 22023; id que não existe apaga zero, sem erro.
--
-- Nenhuma tem parâmetro de tempo (T-04-56): o intervalo é fixo no texto da função e quem chama não escolhe o que é "vencido". `security definer`,
-- `search_path` fixo, dono que não é papel da aplicação, `execute` revogado de `public` e de todos os papéis e concedido só ao `jnf_app`.
-- `jnf_assistente` e `jnf_carga` não executam nenhuma. As mensagens de erro são fixas e nunca trazem valor de linha.

-- ───────────────────────── o histórico de perguntas ─────────────────────────

create or replace function privado.apagar_perguntas_vencidas() returns bigint
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_corte constant timestamptz := now() - interval '90 days';
  v_antes text := current_setting('app.estudante_id', true);
  v_id uuid;
  v_n bigint;
  v_total bigint := 0;
begin
  for v_id in select u.id from auth."user" u loop
    -- O mesmo contexto de `comEstudante`: valido só até o fim da transação, e a política `dono` o lê.
    perform set_config('app.estudante_id', v_id::text, true);
    delete from privado.assistente_pergunta p where p.estudante_id = v_id and p.criada_em < v_corte;
    get diagnostics v_n = row_count;
    v_total := v_total + v_n;
  end loop;
  -- Devolve o contexto do chamador (nulo e vazio valem o mesmo para a política: `nullif(..., '')`).
  perform set_config('app.estudante_id', coalesce(v_antes, ''), true);
  return v_total;
end
$$;

-- ───────────────────────── o livro de uso e de recusa ─────────────────────────

create or replace function acervo.assistente_apagar_vencidos()
returns table (uso_estudante_dia bigint, recusa bigint, janela_minuto bigint, janela_dia bigint, janela_mes bigint)
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_agora constant timestamptz := now();
  v_hoje constant date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  delete from acervo.assistente_uso_estudante_dia e where e.dia < v_hoje - 90;
  get diagnostics uso_estudante_dia = row_count;
  delete from acervo.assistente_recusa r where r.em < v_agora - interval '90 days';
  get diagnostics recusa = row_count;
  delete from acervo.assistente_uso_janela j where j.janela = 'minuto' and j.inicio < v_agora - interval '2 days';
  get diagnostics janela_minuto = row_count;
  delete from acervo.assistente_uso_janela j where j.janela = 'dia' and j.inicio < v_agora - interval '100 days';
  get diagnostics janela_dia = row_count;
  delete from acervo.assistente_uso_janela j where j.janela = 'mes' and j.inicio < v_agora - interval '400 days';
  get diagnostics janela_mes = row_count;
  return next;
end
$$;

-- ───────────────────────── a conta apagada ─────────────────────────

create or replace function acervo.assistente_apagar_do_estudante(p_estudante_id uuid)
returns table (uso_estudante_dia bigint, recusa bigint)
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if p_estudante_id is null then
    raise exception 'o identificador do Estudante é obrigatório' using errcode = '22023';
  end if;
  delete from acervo.assistente_uso_estudante_dia e where e.estudante_id = p_estudante_id;
  get diagnostics uso_estudante_dia = row_count;
  delete from acervo.assistente_recusa r where r.estudante_id = p_estudante_id;
  get diagnostics recusa = row_count;
  return next;
end
$$;

-- ───────────────────────── privilégios ─────────────────────────

revoke all on function privado.apagar_perguntas_vencidas() from public;
revoke all on function privado.apagar_perguntas_vencidas() from jnf_app, jnf_carga, jnf_assistente;
grant execute on function privado.apagar_perguntas_vencidas() to jnf_app;

revoke all on function acervo.assistente_apagar_vencidos() from public;
revoke all on function acervo.assistente_apagar_vencidos() from jnf_app, jnf_carga, jnf_assistente;
grant execute on function acervo.assistente_apagar_vencidos() to jnf_app;

revoke all on function acervo.assistente_apagar_do_estudante(uuid) from public;
revoke all on function acervo.assistente_apagar_do_estudante(uuid) from jnf_app, jnf_carga, jnf_assistente;
grant execute on function acervo.assistente_apagar_do_estudante(uuid) to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se algo ficou fora da matriz acima:
--   - cada nome tem UMA assinatura só (sobrecarga com intervalo escolhido por quem chama reprova, T-04-56);
--   - cada função é `security definer`, de `search_path` fixo em pg_catalog e de dono que não é papel da aplicação;
--   - só o dono e o `jnf_app` têm privilégio na função, e só EXECUTE, sem repasse; o PUBLIC não tem nada;
--   - o que cada papel de fato alcança (inclui papel de que é membro): só o `jnf_app` executa;
--   - NENHUM papel da aplicação (Assistente, aplicativo, carga) tem `delete` ou `truncate` em tabela `acervo.assistente_*`: a retenção é a única
--     porta de apagar, e o Assistente segue sem `delete` (o ADIADO da 0044).
do $$
declare
  funcoes regprocedure[] := array['privado.apagar_perguntas_vencidas()'::regprocedure,
                                  'acervo.assistente_apagar_vencidos()'::regprocedure,
                                  'acervo.assistente_apagar_do_estudante(uuid)'::regprocedure];
  nomes text[] := array['apagar_perguntas_vencidas', 'assistente_apagar_vencidos', 'assistente_apagar_do_estudante'];
  esquemas text[] := array['privado', 'acervo', 'acervo'];
  obrigatorias text[] := array['assistente_uso_estudante_dia', 'assistente_recusa', 'assistente_uso_janela'];
  funcao regprocedure;
  p record;
  a record;
  t record;
  papel text;
  nome text;
  i integer;
begin
  for i in 1 .. array_length(funcoes, 1) loop
    funcao := funcoes[i];
    if (select count(*) from pg_proc pr where pr.proname = nomes[i] and pr.pronamespace = esquemas[i]::regnamespace) <> 1 then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: a funcao %s tem mais de uma assinatura (intervalo escolhido por quem chama)', funcao);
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
    -- O que cada papel de fato alcança (inclui o que veio de papel de que é membro).
    foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
      if has_function_privilege(papel, funcao, 'execute') is distinct from (papel = 'jnf_app') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s com execucao fora da matriz na funcao %s', papel, funcao);
      end if;
    end loop;
  end loop;

  -- As tabelas que as funções apagam existem (a verificação não passa em silêncio por tabela ausente).
  foreach nome in array obrigatorias loop
    if to_regclass('acervo.' || nome) is null then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela acervo.%s ausente, nada foi verificado', nome);
    end if;
  end loop;

  -- Apagar é só pelas funções: nenhum papel da aplicação tem `delete` nem `truncate` em tabela `assistente_*` do acervo.
  for t in
    select cl.oid, cl.relname
      from pg_class cl
     where cl.relnamespace = 'acervo'::regnamespace and cl.relname like 'assistente\_%' and cl.relkind in ('r', 'p')
     order by cl.relname
  loop
    foreach papel in array array['jnf_assistente', 'jnf_app', 'jnf_carga'] loop
      if has_table_privilege(papel, t.oid, 'delete,truncate') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel %s com delete ou truncate (so a retencao apaga)', t.relname, papel);
      end if;
    end loop;
  end loop;
end
$$;
