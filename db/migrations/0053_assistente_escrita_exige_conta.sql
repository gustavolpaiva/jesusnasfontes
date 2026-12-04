-- 0053 — Assistente: toda escrita por conta serializa com a remoção da conta e recusa conta inexistente (correção pós-Codex dos planos 04-21a,
-- 04-21b e 04-22; ASST-14, PRIV-03). Idempotente. Sem segredo, SEM tabela, SEM esquema, SEM extensão e SEM privilégio novo em tabela: uma função
-- e dois gatilhos.
--
-- O DEFEITO: o livro de uso e de recusa (`acervo.assistente_uso_estudante_dia` e `acervo.assistente_recusa`, 0044) não tem chave estrangeira para a
-- conta, de propósito (a retenção apaga por conta). Uma pergunta que pausou ANTES do consumo e retomou DEPOIS de a conta ser removida recriava a
-- linha de uso (o rastro de quem já apagou a conta) ou gravava a recusa com o id apagado; as escritas em `privado.*` (histórico e aceite) falhavam
-- com a violação da chave estrangeira, que traz o id no detalhe. Nenhuma das escritas tomava a trava da remoção.
--
-- A TRAVA É UMA SÓ: `removerConta` pede, primeiro, `pg_advisory_xact_lock(hashtextextended('jnf-progresso:<id>', 0))` (a mesma das escritas de
-- progresso) e depois a linha do usuário `for update`, e ao fim limpa o livro. `acervo.assistente_exigir_conta(uuid)` toma ESSA trava, na mesma
-- ordem (primeiro a de aviso, depois a linha com `for key share`: nunca o inverso, então não há impasse), e a mantém até o fim da transação de
-- quem escreve. Quem escreve antes termina antes da remoção (que então leva a linha, na limpeza do livro); quem chega depois recebe o erro
-- `JN404` ("conta inexistente", texto fixo, nunca o id) e não grava nada. O texto da trava e o do código `JN404` são os de
-- `src/modules/assistente/conta-existente.ts` (o teste os prende).
--
-- Os dois gatilhos `before insert` (uso por Estudante e recusa com Estudante) chamam a mesma função: é a rede de proteção, para que um caminho
-- novo que esqueça de chamar `exigirConta` no código não consiga criar linha órfã. Recusa sem Estudante (id nulo, a sonda do verificador) passa.
--
-- Privilégio: a função é `security definer` (o Assistente não enxerga `auth`), com `search_path` fixo, e executável SÓ pelo `jnf_app` (as escritas
-- em `privado.*`) e pelo `jnf_assistente` (o livro); `jnf_carga` e o PUBLIC não executam. Os gatilhos não dão privilégio nenhum.

create or replace function acervo.assistente_exigir_conta(p_estudante_id uuid) returns void
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if p_estudante_id is null then
    raise exception 'o identificador do Estudante é obrigatório' using errcode = '22023';
  end if;
  -- A mesma trava de `removerConta` e das escritas de progresso (`travarProgresso`): o texto é o do código, com o uuid na forma canônica.
  perform pg_advisory_xact_lock(hashtextextended('jnf-progresso:' || p_estudante_id::text, 0));
  -- Depois da trava, a leitura já enxerga o que a remoção confirmou; `for key share` ainda segura a linha contra quem apague a conta por outro caminho.
  perform 1 from auth."user" u where u.id = p_estudante_id for key share;
  if not found then
    raise exception 'conta inexistente' using errcode = 'JN404';
  end if;
end
$$;

create or replace function acervo.assistente_trava_conta() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  if new.estudante_id is not null then
    perform acervo.assistente_exigir_conta(new.estudante_id);
  end if;
  return new;
end
$$;

drop trigger if exists assistente_uso_estudante_dia_exige_conta on acervo.assistente_uso_estudante_dia;
create trigger assistente_uso_estudante_dia_exige_conta
  before insert on acervo.assistente_uso_estudante_dia
  for each row execute function acervo.assistente_trava_conta();

drop trigger if exists assistente_recusa_exige_conta on acervo.assistente_recusa;
create trigger assistente_recusa_exige_conta
  before insert on acervo.assistente_recusa
  for each row execute function acervo.assistente_trava_conta();

-- ───────────────────────── privilégios ─────────────────────────

revoke all on function acervo.assistente_exigir_conta(uuid) from public;
revoke all on function acervo.assistente_exigir_conta(uuid) from jnf_app, jnf_carga, jnf_assistente;
grant execute on function acervo.assistente_exigir_conta(uuid) to jnf_app, jnf_assistente;

revoke all on function acervo.assistente_trava_conta() from public;
revoke all on function acervo.assistente_trava_conta() from jnf_app, jnf_carga, jnf_assistente;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se algo ficou fora da matriz acima:
--   - cada função tem UMA assinatura, é `security definer`, de `search_path` fixo em pg_catalog e de dono que não é papel da aplicação;
--   - quem executa a de conferência: o dono, o `jnf_app` e o `jnf_assistente` (só EXECUTE, sem repasse); o PUBLIC e o `jnf_carga` não;
--   - a do gatilho não é executável por papel da aplicação nem pelo PUBLIC;
--   - os dois gatilhos existem, ligados, `before insert`, por linha, e chamam a função do gatilho.
do $$
declare
  conferir regprocedure := 'acervo.assistente_exigir_conta(uuid)'::regprocedure;
  gatilho regprocedure := 'acervo.assistente_trava_conta()'::regprocedure;
  funcao regprocedure;
  p record;
  a record;
  g record;
  papel text;
  tabela text;
  alvo regclass;
begin
  foreach funcao in array array[conferir, gatilho] loop
    if (select count(*) from pg_proc pr
         where pr.proname = (select pr2.proname from pg_proc pr2 where pr2.oid = funcao)
           and pr.pronamespace = 'acervo'::regnamespace) <> 1 then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: a funcao %s tem mais de uma assinatura', funcao);
    end if;
    select pr.prosecdef, pr.proconfig, pr.proowner into p from pg_proc pr where pr.oid = funcao;
    if not p.prosecdef then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: a funcao %s nao e security definer', funcao);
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
        raise exception using errcode = '42501', message = format('privilegio fora da matriz: o publico (PUBLIC) executa a funcao %s', funcao);
      end if;
      if a.grantee <> p.proowner
         and (funcao = gatilho or a.grantee not in ('jnf_app'::regrole::oid, 'jnf_assistente'::regrole::oid)) then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem privilegio na funcao %s', a.grantee::regrole, funcao);
      end if;
      if a.grantee <> p.proowner and (a.is_grantable or a.privilege_type <> 'EXECUTE') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: papel %s tem mais que EXECUTE, ou o repasse, na funcao %s', a.grantee::regrole, funcao);
      end if;
    end loop;
  end loop;

  foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
    if has_function_privilege(papel, conferir, 'execute') is distinct from (papel in ('jnf_app', 'jnf_assistente')) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s com execucao fora da matriz na funcao %s', papel, conferir);
    end if;
    if has_function_privilege(papel, gatilho, 'execute') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s executa a funcao do gatilho %s', papel, gatilho);
    end if;
  end loop;

  foreach tabela in array array['assistente_uso_estudante_dia', 'assistente_recusa'] loop
    alvo := to_regclass('acervo.' || tabela);
    if alvo is null then
      raise exception using errcode = '42501', message = format('privilegio fora da matriz: tabela acervo.%s ausente, nada foi verificado', tabela);
    end if;
    select t.tgenabled, t.tgtype, t.tgfoid into g
      from pg_trigger t
     where t.tgrelid = alvo and t.tgname = tabela || '_exige_conta' and not t.tgisinternal;
    -- tgtype: bit 1 = por linha, bit 2 = before, bit 4 = insert (e nenhum outro evento: update, delete e truncate desligados).
    if not found or g.tgenabled <> 'O' or g.tgfoid <> gatilho::oid or (g.tgtype & 127) <> (1 | 2 | 4) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: acervo.%s sem o gatilho before insert por linha que exige a conta', tabela);
    end if;
  end loop;
end
$$;
