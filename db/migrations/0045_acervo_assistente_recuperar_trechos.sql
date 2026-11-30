-- 0045 — Acervo: a recuperação do Assistente por texto integral (plano 03-61, D-27, D-35, D-33, ASST-11). Idempotente. Sem segredo.
--
-- A numeração é DESTE plano e fica fixa: as migrações 0040 a 0044 pousam depois (ondas seguintes) e o executor de migrações aceita a
-- lacuna (ele só AVISA quando uma pendente tem número menor que a maior aplicada; em banco novo tudo entra em ordem de nome).
--
-- D-35 em três linhas: a 0037 deu ao aplicativo a ficha revisada por IA e deixou o Assistente de fora de propósito; a D-27 pedia que o
-- Assistente lesse o que o Estudante lê; os dois só conciliam sem expor nada novo ao Assistente antes do portão da Fase 4. Esta função
-- espelha, por isso, a visibilidade que o `jnf_assistente` JÁ tinha (0017 e 0021): Fonte integral publicada e ficha com verificação
-- HUMANA de hash igual ao do conteúdo atual. SEM a ficha revisada por IA, sem rascunho de Admin, sem Fonte não publicada.
--
-- Por que uma função e não `select` direto (achado SP-7 da 0021): sob política de linha o operador `@@` não usa o índice GIN. A função
-- é `security definer` do dono do esquema, devolve só IDENTIFICADORES e posição (nenhum texto) e o texto sai depois por JUNÇÃO como
-- `jnf_assistente` (plano 62), com a política de linha valendo de novo: um erro aqui, no pior caso, deixa passar um identificador que a
-- política depois recusa. Nenhuma política de linha é criada nem alterada, e nenhuma tabela é criada: não há o que o bootstrap
-- (scripts/db/bootstrap-papeis.ts:25-41) conceda por padrão a mais; o bloco do fim confere a matriz e FALHA ALTO se algo saiu dela.
--
-- Um termo por idioma, como a busca do Estudante: `p_termo_pt` (resumo e palavras-chave da seção, tese e itens da ficha) e `p_termo_en`
-- (texto do parágrafo em inglês). Termo nulo, vazio ou só de palavras vazias não acha nada e não dá erro. O limite é cortado em 50.
--
-- Unidades devolvidas (`tipo`): 'secao' (resumo em português), 'paragrafo' (texto em inglês), 'ficha' (tese) e 'ficha-item'.

create or replace function acervo.recuperar_trechos(p_termo_pt text, p_termo_en text, p_limite integer)
returns table (
  pos bigint, tipo text, fonte_id uuid, secao_id text, par_id text, item_id text, rank real
)
language sql stable security definer
set search_path = pg_catalog
as $$
  with q as (
    select websearch_to_tsquery('public.pt_unaccent', p_termo_pt) as pt,
           websearch_to_tsquery('english', p_termo_en) as en
  ),
  cand as (
    select 'secao'::text as tipo, f.id as fonte_id, s.id as secao_id, null::text as par_id, null::text as item_id,
           ts_rank(s.tsv_pt, q.pt) as r
      from acervo.fonte_secao s
      join acervo.fonte f on f.id = s.fonte_id
      cross join q
     where s.tsv_pt @@ q.pt
       and f.tipo_texto = 'integral' and f.publicada
    union all
    select 'paragrafo'::text, f.id, s.id, p.id, null::text, ts_rank(p.tsv_en, q.en)
      from acervo.fonte_paragrafo p
      join acervo.fonte_secao s on s.id = p.secao_id
      join acervo.fonte f on f.id = s.fonte_id
      cross join q
     where p.tsv_en @@ q.en
       and f.tipo_texto = 'integral' and f.publicada
    union all
    select 'ficha'::text, f.id, null::text, null::text, null::text, ts_rank(fi.tsv_pt, q.pt)
      from acervo.ficha fi
      join acervo.fonte f on f.id = fi.fonte_id
      join acervo.verificacao_ficha v on v.ficha_id = fi.fonte_id and v.ficha_hash = fi.conteudo_hash
      cross join q
     where fi.tsv_pt @@ q.pt
       and f.tipo_texto = 'ficha'
    union all
    select 'ficha-item'::text, f.id, null::text, null::text, i.id, ts_rank(i.tsv_pt, q.pt)
      from acervo.ficha_item i
      join acervo.ficha fi on fi.fonte_id = i.ficha_id
      join acervo.fonte f on f.id = fi.fonte_id
      join acervo.verificacao_ficha v on v.ficha_id = fi.fonte_id and v.ficha_hash = fi.conteudo_hash
      cross join q
     where i.tsv_pt @@ q.pt
       and f.tipo_texto = 'ficha'
  ),
  ordenado as (
    select row_number() over (order by r desc, tipo, fonte_id, secao_id, par_id, item_id) as pos,
           tipo, fonte_id, secao_id, par_id, item_id, r as rank
      from cand
  )
  select pos, tipo, fonte_id, secao_id, par_id, item_id, rank
    from ordenado
   order by pos
   limit greatest(0, least(coalesce(p_limite, 20), 50))
$$;

revoke all on function acervo.recuperar_trechos(text, text, integer) from public;
revoke all on function acervo.recuperar_trechos(text, text, integer) from jnf_app, jnf_carga;
grant execute on function acervo.recuperar_trechos(text, text, integer) to jnf_assistente;

-- ───────────────────────── autoverificação: falha alto se algum privilégio ficou fora da matriz (D-33) ─────────────────────────
--
--   - só o dono da função e o `jnf_assistente` executam; ninguém por PUBLIC, nem o aplicativo, nem a carga;
--   - a função é `security definer` com o caminho de busca fixo em pg_catalog;
--   - nenhum dos três papéis da aplicação é membro de papel algum (`SET ROLE` ou herança, inclusive pg_read_all_data): o que a função
--     nega, ele não alcança por papel;
--   - o Assistente continua sem NENHUM privilégio em tabela do Mapa (o `select` padrão do bootstrap só vale onde a migração não revogou).
do $$
declare
  r record;
  v_fn regprocedure := 'acervo.recuperar_trechos(text,text,integer)'::regprocedure;
  v_dono oid;
  v_definer boolean;
  v_config text[];
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
begin
  for r in
    select m.member::regrole::text as de, m.roleid::regrole::text as para
      from pg_auth_members m
     where m.member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)
     order by 1, 2
  loop
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e membro do papel %s', r.de, r.para);
  end loop;

  select p.proowner, p.prosecdef, p.proconfig into v_dono, v_definer, v_config from pg_proc p where p.oid = v_fn;
  if v_definer is not true or v_config is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: recuperar_trechos precisa ser security definer com search_path fixo';
  end if;

  -- Quem pode executar, lido do ACL (PUBLIC aparece como grantee 0; função sem ACL explícito vale o padrão do catálogo).
  for r in
    select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as quem, a.grantee
      from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
     where p.oid = v_fn and a.privilege_type = 'EXECUTE'
     order by 1
  loop
    if r.grantee <> v_dono and r.grantee <> 'jnf_assistente'::regrole then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: recuperar_trechos executavel por %s', r.quem);
    end if;
  end loop;
  if has_function_privilege('jnf_app', v_fn, 'execute') or has_function_privilege('jnf_carga', v_fn, 'execute')
     or not has_function_privilege('jnf_assistente', v_fn, 'execute') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: recuperar_trechos so o jnf_assistente executa';
  end if;

  for r in
    select cl.oid, cl.relname
      from pg_class cl
     where cl.relnamespace = 'acervo'::regnamespace and cl.relkind in ('r', 'p') and cl.relname like 'mapa\_%'
     order by cl.relname
  loop
    if has_table_privilege('jnf_assistente', r.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_assistente', r.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s', r.relname, 'jnf_assistente');
    end if;
  end loop;
end
$$;
