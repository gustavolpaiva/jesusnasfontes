-- 0057 — Propostas de fonte: o limite de Propostas pendentes por Estudante, imposto pelo banco (plano 05-08b; PROP-01; AD5-08; T-05-24).
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar extensão. Duas funções e um gatilho em `privado`; nenhuma tabela nova.
--
--   privado.limite_de_propostas_pendentes()   o número do limite (5), imutável
--   privado.limitar_propostas_pendentes()     função do gatilho: sob trava consultiva por Estudante, conta as pendentes e recusa a que passa do limite
--   gatilho limitar_propostas_pendentes       `before insert for each row` em `privado.proposta_de_fonte`
--
-- "Pendente" é a Proposta SEM linha em `admin.decisao_de_proposta_de_fonte` (0055). A função do gatilho roda com os direitos de QUEM INSERE
-- (não é `security definer`): a leitura passa pela RLS do Estudante, que só enxerga as próprias Propostas e as decisões delas. Duas abas do
-- mesmo Estudante serializam na trava `pg_advisory_xact_lock` (uma chave por Estudante, tomada ANTES de contar e solta no fim da transação):
-- a segunda só conta depois que a primeira confirmou, então vê a quinta. A chave da trava é o par (constante do limite, hash do id do
-- Estudante) em dois inteiros SEPARADOS, nunca um texto concatenado; colisão de hash só serializa dois Estudantes sem errar a contagem.
--
-- Erro: `P0001` com a restrição `limite_de_pendentes` e texto fixo, sem dado da Proposta.
--
-- Privilégio: as duas funções nascem sem `execute` para o PUBLIC. O aplicativo (`jnf_app`) executa só a do número (a do gatilho dispensa
-- `execute` no disparo); o Assistente e a carga não executam nenhuma.

create or replace function privado.limite_de_propostas_pendentes()
returns integer
language sql
immutable
set search_path = pg_catalog, pg_temp
as $f$ select 5 $f$;

comment on function privado.limite_de_propostas_pendentes() is
  'PROVISORIO (item do dono 2): mudar este numero exige uma NOVA migracao, e LIMITE_DE_PENDENTES em campos.ts precisa mudar junto.';

create or replace function privado.limitar_propostas_pendentes()
returns trigger
language plpgsql
set search_path = pg_catalog, pg_temp
as $f$
declare
  pendentes integer;
begin
  -- Só vale em READ COMMITTED (mesma decisão da 0019): em REPEATABLE READ ou SERIALIZABLE o retrato da transação é anterior à espera pela
  -- trava, e a contagem veria as pendentes de antes da inserção que acabou de confirmar (seis pendentes em vez de cinco). Recusar é mais
  -- simples de provar do que reler; nenhum caminho do produto insere Proposta fora do nível padrão.
  if current_setting('transaction_isolation') <> 'read committed' then
    raise exception using errcode = '0A000',
      message = 'limite de propostas pendentes: esta escrita exige READ COMMITTED';
  end if;
  -- A trava vem ANTES da contagem; a contagem é uma instrução nova (READ COMMITTED), então enxerga o que a transação anterior confirmou.
  perform pg_advisory_xact_lock(hashtext('proposta_de_fonte_limite'), hashtext(new.estudante_id::text));
  select count(*)::integer into pendentes
    from privado.proposta_de_fonte p
   where p.estudante_id = new.estudante_id
     and not exists (
       select 1 from admin.decisao_de_proposta_de_fonte d where d.proposta_id = p.id);
  if pendentes >= privado.limite_de_propostas_pendentes() then
    raise exception using errcode = 'P0001', constraint = 'limite_de_pendentes',
      message = 'limite de propostas pendentes atingido';
  end if;
  return new;
end
$f$;

drop trigger if exists limitar_propostas_pendentes on privado.proposta_de_fonte;
create trigger limitar_propostas_pendentes
  before insert on privado.proposta_de_fonte
  for each row execute function privado.limitar_propostas_pendentes();

revoke all on function privado.limite_de_propostas_pendentes() from public, jnf_app, jnf_carga, jnf_assistente;
revoke all on function privado.limitar_propostas_pendentes() from public, jnf_app, jnf_carga, jnf_assistente;
grant execute on function privado.limite_de_propostas_pendentes() to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor de dado, se algo ficou fora do previsto acima:
--   - o gatilho não existe, está desligado, não é `before insert for each row` ou aponta para outra função;
--   - alguma das duas funções não existe, tem dono papel da aplicação, é `security definer` ou não fixa o `search_path`;
--   - o Assistente, a carga ou o PUBLIC executam alguma delas, ou o aplicativo executa a do gatilho;
--   - a função do limite não é imutável ou não devolve 5.
do $$
declare
  f record;
  papel text;
  g record;
  n integer;
begin
  for f in
    select * from (values
      ('privado.limite_de_propostas_pendentes()', 'limite_de_propostas_pendentes'),
      ('privado.limitar_propostas_pendentes()', 'limitar_propostas_pendentes')
    ) as v (assinatura, nome)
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
    -- O Assistente e a carga não executam nenhuma; o aplicativo executa só a do número.
    foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
      if has_function_privilege(papel, to_regprocedure(f.assinatura), 'execute') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel %s executa', f.assinatura, papel);
      end if;
    end loop;
    if (f.nome = 'limite_de_propostas_pendentes')
       is distinct from has_function_privilege('jnf_app', to_regprocedure(f.assinatura), 'execute') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, papel jnf_app com execute fora da matriz', f.assinatura);
    end if;
  end loop;

  if (select p.provolatile from pg_proc p where p.oid = to_regprocedure('privado.limite_de_propostas_pendentes()')) is distinct from 'i' then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.limite_de_propostas_pendentes() nao e imutavel';
  end if;
  if privado.limite_de_propostas_pendentes() is distinct from 5 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.limite_de_propostas_pendentes() nao devolve o limite previsto';
  end if;

  -- O gatilho: um só, ligado, `before insert for each row`, apontando para a função certa.
  select count(*) into n from pg_trigger t
   where t.tgrelid = 'privado.proposta_de_fonte'::regclass and not t.tgisinternal;
  if n <> 1 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.proposta_de_fonte com gatilho a mais ou a menos';
  end if;
  select t.tgenabled, t.tgtype, t.tgfoid into g
    from pg_trigger t
   where t.tgrelid = 'privado.proposta_de_fonte'::regclass and t.tgname = 'limitar_propostas_pendentes' and not t.tgisinternal;
  if not found then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.proposta_de_fonte sem o gatilho limitar_propostas_pendentes';
  end if;
  if g.tgenabled is distinct from 'O' then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.proposta_de_fonte, gatilho limitar_propostas_pendentes desligado';
  end if;
  -- tgtype: 1 por linha, 2 antes, 4 insert (e nenhum outro evento).
  if g.tgtype is distinct from 7 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.proposta_de_fonte, gatilho limitar_propostas_pendentes fora de before insert for each row';
  end if;
  if g.tgfoid is distinct from to_regprocedure('privado.limitar_propostas_pendentes()') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.proposta_de_fonte, gatilho limitar_propostas_pendentes aponta para outra funcao';
  end if;
end
$$;
