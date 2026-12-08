-- 0056 — Propostas de fonte: a decisão do Admin com segundo fator (plano 05-08a; PROP-03, PROP-04; AD5-02, AD5-03).
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar extensão. O limite de pendentes é de outra migração (0057).
--
--   admin.decidir_proposta_de_fonte(p_sessao, p_proposta, p_decisao, p_motivo) returns uuid
--     A ÚNICA porta que grava a decisão e a tarefa de ficha (molde da 0020: `security definer`, `search_path` fixo, segundo fator
--     reexigido DENTRO do banco). Aprovar grava a decisão e o rascunho da tarefa de ficha na MESMA transação e devolve o id da tarefa;
--     recusar grava só a decisão e devolve nulo. NENHUMA escrita em `acervo.*`: aprovar não publica Fonte nem ficha (PROP-04).
--   Erros: 42501 sem segundo fator · 22023 decisão ou motivo inválido · P0002 Proposta inexistente · 40001 já decidida.
--   Execução: só `jnf_app`. Dona: quem aplica a migração (nunca um papel da aplicação).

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
  -- Apara o espaço do Unicode e as quebras de linha das pontas (`btrim` só tira o espaço comum: um motivo de três quebras de linha passava, 05-33a banco r3).
  v_motivo := regexp_replace(coalesce(p_motivo, ''), '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g');
  -- Mesma conta do banco e da aplicacao: invisivel e recusado e o tamanho e medido DEPOIS da NFC (05-33a banco r4).
  if v_motivo ~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]' then
    raise exception 'motivo com caractere invisivel' using errcode = '22023';
  end if;
  v_motivo := normalize(v_motivo, nfc);
  if char_length(v_motivo) < 3 or char_length(v_motivo) > 1000 then
    raise exception 'motivo fora do tamanho' using errcode = '22023';
  end if;

  -- A Proposta mora sob RLS FORÇADA: a dona da função só a lê com a política do Admin, que a sessão acabou de provar. Sem `for share`:
  -- ele exigiria também uma política de `update` (que não existe); a chave estrangeira da decisão já trava a linha da Proposta.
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
    insert into admin.tarefa_de_ficha (proposta_id, autor, titulo, edicao)
    values (p_proposta, v_proposta.autor, v_proposta.titulo, v_proposta.edicao)
    returning id into v_tarefa;
  end if;
  return v_tarefa;
end
$$;

revoke all on function admin.decidir_proposta_de_fonte(uuid, uuid, text, text) from public;
revoke all on function admin.decidir_proposta_de_fonte(uuid, uuid, text, text) from jnf_carga, jnf_assistente;
grant execute on function admin.decidir_proposta_de_fonte(uuid, uuid, text, text) to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se:
--   - a função não existe, não é `security definer`, não tem `search_path` fixo em pg_catalog ou tem dono que é papel da aplicação;
--   - qualquer papel além do dono e de `jnf_app` (PUBLIC incluído) pode executá-la, ou `jnf_app` tem mais que EXECUTE ou repasse;
--   - `jnf_assistente` ou `jnf_carga` alcança alguma das três tabelas de Proposta (privado e admin) tocadas por esta fase.
do $$
declare
  funcao oid := to_regprocedure('admin.decidir_proposta_de_fonte(uuid,uuid,text,text)');
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  p record;
  a record;
  papel text;
  tabela text;
begin
  if funcao is null then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto admin.decidir_proposta_de_fonte nao existe';
  end if;
  select pr.prosecdef, pr.proconfig, pr.proowner into p from pg_proc pr where pr.oid = funcao;
  if p.proowner in ('jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e dono da funcao admin.decidir_proposta_de_fonte', p.proowner::regrole);
  end if;
  if not p.prosecdef then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: a funcao admin.decidir_proposta_de_fonte nao e security definer';
  end if;
  if p.proconfig is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: a funcao admin.decidir_proposta_de_fonte nao tem search_path fixo em pg_catalog';
  end if;
  for a in
    select x.grantee, x.privilege_type, x.is_grantable
      from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
     where pr.oid = funcao
  loop
    if a.grantee = 0 then
      raise exception using errcode = '42501',
        message = 'privilegio fora da matriz: o publico (PUBLIC) executa a funcao admin.decidir_proposta_de_fonte';
    end if;
    if a.grantee <> p.proowner and a.grantee <> 'jnf_app'::regrole::oid then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s tem privilegio na funcao admin.decidir_proposta_de_fonte', a.grantee::regrole);
    end if;
    if a.grantee <> p.proowner and (a.is_grantable or a.privilege_type <> 'EXECUTE') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s tem mais que EXECUTE, ou o repasse, na funcao admin.decidir_proposta_de_fonte', a.grantee::regrole);
    end if;
  end loop;
  -- O que cada papel de fato alcança (inclui o que veio de papel de que é membro).
  foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
    if has_function_privilege(papel, funcao, 'execute') is distinct from (papel = 'jnf_app') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s com execucao fora da matriz na funcao admin.decidir_proposta_de_fonte', papel);
    end if;
  end loop;
  -- O Assistente e a carga continuam sem alcançar as tabelas de Proposta (nem em coluna).
  foreach tabela in array array['privado.proposta_de_fonte', 'admin.decisao_de_proposta_de_fonte', 'admin.tarefa_de_ficha'] loop
    foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
      if has_table_privilege(papel, tabela::regclass, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
         or has_any_column_privilege(papel, tabela::regclass, 'select,insert,update,references') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel %s', tabela, papel);
      end if;
    end loop;
  end loop;
end
$$;
