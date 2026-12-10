-- 0064 — Propostas de fonte e Retornos: o teto de envios por Estudante em 24 horas, imposto pelo banco (pedido do dono, 10/12/2026: "rate limit" contra robô e automação).
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar extensão. Quatro funções e dois gatilhos em `privado`; nenhuma tabela nem coluna nova.
--
--   privado.limite_de_propostas_por_dia()   o número do teto (10), imutável
--   privado.limitar_propostas_por_dia()     função do gatilho: sob trava consultiva por Estudante, conta as Propostas das últimas 24 h e recusa o que passa do teto
--   gatilho limitar_propostas_por_dia       `before insert for each row` em `privado.proposta_de_fonte`
--   privado.limite_de_retornos_por_dia()    o número do teto (10), imutável
--   privado.limitar_retornos_por_dia()      idem para os Retornos
--   gatilho limitar_retornos_por_dia        `before insert for each row` em `privado.retorno`
--
-- É um teto de JANELA, somado ao de PENDENTES das migrações 0057 e 0060 (que seguem como estão: cinco pendentes ao mesmo tempo). Conta TODAS as linhas do Estudante
-- criadas nas últimas 24 horas, inclusive as já decididas (acatadas, recusadas, tarefa criada): quem tem conta e envia sem parar não escapa por ter as decisões
-- em dia. Os dois gatilhos são NOVOS e separados dos de pendentes (nenhuma função antiga é refeita; o texto das migrações 0057 e 0060 não muda). Molde: 0057 e 0060.
--
-- A função do gatilho roda com os direitos de QUEM INSERE (não é `security definer`): as duas tabelas têm RLS forçada, e a leitura passa pela política do
-- Estudante, que só enxerga as próprias linhas. Definer não acrescentaria visibilidade nenhuma e abriria um caminho de privilégio.
--
-- A trava `pg_advisory_xact_lock` é tomada ANTES de contar e solta no fim da transação: a segunda aba só conta depois que a primeira confirmou. A chave é o par
-- (constante PRÓPRIA do teto diário, hash do id do Estudante) em dois inteiros SEPARADOS: 'proposta_de_fonte_por_dia' e 'retorno_por_dia', nunca as dos limites de
-- pendentes ('proposta_de_fonte_limite', 'retorno_limite'), nem uma da outra. As duas contagens de um mesmo Estudante não se serializam entre si.
--
-- Só o papel da aplicação (`jnf_app`, `jnf_carga`, `jnf_assistente`) é limitado; a dona do banco passa (precedente da 0063: semente e rotina do dono).
-- Janela: `now() - interval '24 hours'` (o início da transação). Erro: `P0001` com a restrição `limite_por_dia` e texto fixo, sem dado do envio. Fora de READ COMMITTED: `0A000`.
--
-- Os números (10 e 10) são PROVISÓRIOS (pedido do dono): mudar um exige NOVA migração e a constante `LIMITE_POR_DIA` do módulo TypeScript (propostas-de-fonte/campos.ts
-- ou retornos/campos.ts) junto; o teste de integração mede a igualdade.
--
-- Privilégio: as quatro funções nascem sem `execute` para o PUBLIC. O aplicativo (`jnf_app`) executa só as duas do número (a do gatilho dispensa `execute` no disparo);
-- o Assistente e a carga não executam nenhuma.

create or replace function privado.limite_de_propostas_por_dia()
returns integer
language sql
immutable
set search_path = pg_catalog, pg_temp
as $f$ select 10 $f$;

comment on function privado.limite_de_propostas_por_dia() is
  'PROVISORIO (pedido do dono, 10/12/2026): mudar este numero exige uma NOVA migracao, e LIMITE_POR_DIA em campos.ts (propostas-de-fonte) precisa mudar junto.';

create or replace function privado.limitar_propostas_por_dia()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $f$
declare
  do_dia integer;
begin
  -- Só papel da aplicação é limitado; a dona (migração, semente, rotina do dono) passa, como na guarda da 0063: o dono do banco já poderia desligar o gatilho, e a
  -- semente de teste cria dezenas de linhas de um mesmo Estudante de uma vez. [AUTO-DECISION] do worker anti-robo (precedente 0063).
  if current_user not in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
    return new;
  end if;
  -- Só vale em READ COMMITTED (mesma decisão da 0019, da 0057 e da 0060): em REPEATABLE READ ou SERIALIZABLE o retrato da transação é anterior à espera pela
  -- trava, e a contagem veria as linhas de antes da inserção que acabou de confirmar. Recusar é mais simples de provar do que reler.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception using errcode = '0A000',
      message = 'limite de propostas por dia: esta escrita exige READ COMMITTED';
  end if;
  -- A trava vem ANTES da contagem; a contagem é uma instrução nova (READ COMMITTED), então enxerga o que a transação anterior confirmou.
  perform pg_advisory_xact_lock(hashtext('proposta_de_fonte_por_dia'), hashtext(new.estudante_id::text));
  select count(*)::integer into do_dia
    from privado.proposta_de_fonte p
   where p.estudante_id = new.estudante_id
     and p.criada_em > now() - interval '24 hours';
  if do_dia >= privado.limite_de_propostas_por_dia() then
    raise exception using errcode = 'P0001', constraint = 'limite_por_dia',
      message = 'limite de propostas por dia atingido';
  end if;
  return new;
end
$f$;

drop trigger if exists limitar_propostas_por_dia on privado.proposta_de_fonte;
create trigger limitar_propostas_por_dia
  before insert on privado.proposta_de_fonte
  for each row execute function privado.limitar_propostas_por_dia();

create or replace function privado.limite_de_retornos_por_dia()
returns integer
language sql
immutable
set search_path = pg_catalog, pg_temp
as $f$ select 10 $f$;

comment on function privado.limite_de_retornos_por_dia() is
  'PROVISORIO (pedido do dono, 10/12/2026): mudar este numero exige uma NOVA migracao, e LIMITE_POR_DIA em campos.ts (retornos) precisa mudar junto.';

create or replace function privado.limitar_retornos_por_dia()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $f$
declare
  do_dia integer;
begin
  -- Só papel da aplicação é limitado; a dona (migração, semente, rotina do dono) passa, como na guarda da 0063: o dono do banco já poderia desligar o gatilho, e a
  -- semente de teste cria dezenas de linhas de um mesmo Estudante de uma vez. [AUTO-DECISION] do worker anti-robo (precedente 0063).
  if current_user not in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
    return new;
  end if;
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception using errcode = '0A000',
      message = 'limite de retornos por dia: esta escrita exige READ COMMITTED';
  end if;
  perform pg_advisory_xact_lock(hashtext('retorno_por_dia'), hashtext(new.estudante_id::text));
  select count(*)::integer into do_dia
    from privado.retorno r
   where r.estudante_id = new.estudante_id
     and r.criado_em > now() - interval '24 hours';
  if do_dia >= privado.limite_de_retornos_por_dia() then
    raise exception using errcode = 'P0001', constraint = 'limite_por_dia',
      message = 'limite de retornos por dia atingido';
  end if;
  return new;
end
$f$;

drop trigger if exists limitar_retornos_por_dia on privado.retorno;
create trigger limitar_retornos_por_dia
  before insert on privado.retorno
  for each row execute function privado.limitar_retornos_por_dia();

revoke all on function privado.limite_de_propostas_por_dia() from public, jnf_app, jnf_carga, jnf_assistente;
revoke all on function privado.limitar_propostas_por_dia() from public, jnf_app, jnf_carga, jnf_assistente;
revoke all on function privado.limite_de_retornos_por_dia() from public, jnf_app, jnf_carga, jnf_assistente;
revoke all on function privado.limitar_retornos_por_dia() from public, jnf_app, jnf_carga, jnf_assistente;
grant execute on function privado.limite_de_propostas_por_dia() to jnf_app;
grant execute on function privado.limite_de_retornos_por_dia() to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor de dado, se algo ficou fora do previsto acima:
--   - alguma das quatro funções não existe, tem dono papel da aplicação, é `security definer` ou não fixa o `search_path`;
--   - o Assistente, a carga ou o PUBLIC executam alguma delas, ou o aplicativo executa a de um gatilho (ou deixa de executar a do número);
--   - uma função de número não é imutável ou não devolve 10;
--   - um dos dois gatilhos não existe, está desligado, não é `before insert for each row` ou aponta para outra função.
-- Os gatilhos de pendentes (0057, 0060) NÃO são conferidos aqui: têm a autoverificação própria nas migrações deles.
do $$
declare
  f record;
  papel text;
  g record;
begin
  for f in
    select * from (values
      ('privado.limite_de_propostas_por_dia()', true),
      ('privado.limitar_propostas_por_dia()', false),
      ('privado.limite_de_retornos_por_dia()', true),
      ('privado.limitar_retornos_por_dia()', false)
    ) as v (assinatura, e_numero)
  loop
    if to_regprocedure(f.assinatura) is null then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s nao existe', f.assinatura);
    end if;
    select p.prosecdef, p.proowner::regrole::text as dono, p.proconfig into g
      from pg_proc p where p.oid = to_regprocedure(f.assinatura);
    if g.prosecdef then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s e security definer (deve rodar com os direitos de quem insere)', f.assinatura);
    end if;
    if g.dono in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s com dono %s (papel da aplicacao)', f.assinatura, g.dono);
    end if;
    if g.proconfig is null or not (g.proconfig @> array['search_path=pg_catalog, pg_temp']) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s sem search_path fixo', f.assinatura);
    end if;
    -- O PUBLIC não executa nenhuma.
    if exists (
      select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
       where p.oid = to_regprocedure(f.assinatura) and x.grantee = 0) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, o publico (PUBLIC) executa', f.assinatura);
    end if;
    -- O Assistente e a carga não executam nenhuma; o aplicativo executa só as do número.
    foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
      if has_function_privilege(papel, to_regprocedure(f.assinatura), 'execute') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel %s executa', f.assinatura, papel);
      end if;
    end loop;
    if f.e_numero is distinct from has_function_privilege('jnf_app', to_regprocedure(f.assinatura), 'execute') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, papel jnf_app com execute fora da matriz', f.assinatura);
    end if;
    if f.e_numero then
      if (select p.provolatile from pg_proc p where p.oid = to_regprocedure(f.assinatura)) is distinct from 'i' then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s nao e imutavel', f.assinatura);
      end if;
    end if;
  end loop;

  if privado.limite_de_propostas_por_dia() is distinct from 10 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.limite_de_propostas_por_dia() nao devolve o limite previsto';
  end if;
  if privado.limite_de_retornos_por_dia() is distinct from 10 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.limite_de_retornos_por_dia() nao devolve o limite previsto';
  end if;

  -- Os gatilhos: cada um existe, ligado, `before insert for each row`, apontando para a função certa. tgtype: 1 por linha, 2 antes, 4 insert (e nenhum outro evento).
  for f in
    select * from (values
      ('privado.proposta_de_fonte', 'limitar_propostas_por_dia', 'privado.limitar_propostas_por_dia()'),
      ('privado.retorno', 'limitar_retornos_por_dia', 'privado.limitar_retornos_por_dia()')
    ) as v (tabela, gatilho, funcao)
  loop
    select t.tgenabled, t.tgtype, t.tgfoid into g
      from pg_trigger t
     where t.tgrelid = f.tabela::regclass and t.tgname = f.gatilho and not t.tgisinternal;
    if not found then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s sem o gatilho %s', f.tabela, f.gatilho);
    end if;
    if g.tgenabled is distinct from 'O' then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, gatilho %s desligado', f.tabela, f.gatilho);
    end if;
    if g.tgtype is distinct from 7 then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, gatilho %s fora de before insert for each row', f.tabela, f.gatilho);
    end if;
    if g.tgfoid is distinct from to_regprocedure(f.funcao) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, gatilho %s aponta para outra funcao', f.tabela, f.gatilho);
    end if;
  end loop;
end
$$;
