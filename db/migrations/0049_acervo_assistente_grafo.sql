-- 0049 — Acervo: a recuperação do Assistente por GRAFO, só de dado aprovado por humano (plano 04-17, ASST-01, ASST-05; AD-10, D-35).
-- Idempotente. Sem segredo. Sem tabela, sem visão, sem extensão e sem esquema novo (D-33): só uma função.
--
-- O caminho (o mesmo da visão `acervo.mapa_ligacao_fonte`, 0042, e só a situação `aprovada`): da Passagem pedida sobe-se aos Estudos que a cobrem
-- (`conteudo.estudo_passagem`, por sobreposição de intervalo), às Afirmações desses Estudos com APROVAÇÃO VÁLIDA do Admin (`acervo.aprovacao_vale`:
-- texto e conjunto de Citações iguais aos da aprovação e todos os alvos ainda sustentam), às Citações dessas Afirmações que apontam para um PARÁGRAFO
-- de Fonte e, daí, ao parágrafo, à seção e à Fonte. Nada inferido ou só revisado por IA entra (a marca da 0037 não vale aqui): é o contrário
-- da visão do Mapa, que aceita as duas situações. Citação de item de ficha ou de Passagem bíblica não tem parágrafo e nunca volta.
--
-- Visibilidade. A função é `security definer` do dono do esquema e ignora a política de linha; por isso filtra DENTRO dela, pela cadeia real
-- (Citação → parágrafo → seção → Fonte, sem coluna declarada por ninguém): só Fonte `publicada` e `integral`. Os dois filtros repetem o que
-- `aprovacao_vale` já exige dos alvos (`citacoes_sustentadas`): é defesa em profundidade e fica de propósito, para que um defeito numa das duas
-- camadas não abra a recuperação. Devolve só a posição e IDENTIFICADORES (nenhum texto); o texto sai depois, por JUNÇÃO como `jnf_assistente`,
-- com a política de linha valendo de novo (como a 0045 e a 0047). Todo parágrafo devolvido é também legível pelo aplicativo.
--
-- A função é a ÚNICA porta: o Assistente continua sem NENHUM privilégio em `conteudo` (nem uso do esquema) e em `acervo.mapa_*`. A autoverificação
-- do fim da migração falha alto se isso mudar.
--
-- Ordem: maior sobreposição primeiro, contada em VERSÍCULOS que existem na tabela `acervo.versiculo` (a diferença entre chaves BBCCCVVV não conta
-- versículos quando o intervalo atravessa capítulo), depois o identificador do parágrafo em ordenação binária (`C`), que não depende da
-- configuração de idioma do servidor. O parágrafo achado por mais de um caminho volta uma vez, com a melhor sobreposição. Teto de 20.
--
-- Entrada fora do domínio (nula, invertida, versículo ou capítulo zero, livro fora de 1 a 66) devolve vazio, sem erro. Limite nulo vale 20; 0 ou
-- negativo devolve vazio; acima de 20 vale 20.
--
-- Privilégio (a migração não cria tabela, então a matriz de tests/support/matriz-privilegios/assistente-grafo.ts é vazia por desenho): execute
-- revogado de todos e concedido só ao `jnf_assistente`; `jnf_app` e `jnf_carga` levam 42501.

create or replace function acervo.recuperar_por_grafo(p_inicio integer, p_fim integer, p_limite integer)
returns table (pos bigint, paragrafo_id text, fonte_id uuid)
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_limite integer := greatest(0, least(coalesce(p_limite, 20), 20));
begin
  if p_inicio is null or p_fim is null or v_limite = 0 or p_inicio > p_fim then
    return;
  end if;
  -- Domínio: chave BBCCCVVV de livro 1 a 66, capítulo e versículo de 1 a 999, nas duas pontas.
  if p_inicio < 1001001 or p_fim > 66999999
     or p_inicio % 1000 < 1 or (p_inicio / 1000) % 1000 < 1
     or p_fim % 1000 < 1 or (p_fim / 1000) % 1000 < 1 then
    return;
  end if;
  return query
    select (row_number() over (order by c.sobre desc, c.pid collate "C"))::bigint, c.pid, c.fid
      from (
        select p.id as pid, f.id as fid, max(e.sobre) as sobre
          from (
            select ep.estudo_id as eid,
                   (select count(*)
                      from acervo.versiculo v
                     where v.id between greatest(ep.versiculo_inicio, p_inicio) and least(ep.versiculo_fim, p_fim)) as sobre
              from conteudo.estudo_passagem ep
             where ep.versiculo_inicio <= p_fim and ep.versiculo_fim >= p_inicio
          ) e
          join acervo.afirmacao a on a.estudo_id = e.eid
          join acervo.citacao ci on ci.afirmacao_id = a.id and ci.fonte_paragrafo_id is not null
          join acervo.fonte_paragrafo p on p.id = ci.fonte_paragrafo_id
          join acervo.fonte_secao s on s.id = p.secao_id
          join acervo.fonte f on f.id = s.fonte_id
         where acervo.aprovacao_vale(a.id)
           and f.tipo_texto = 'integral' and f.publicada
         group by p.id, f.id
         order by max(e.sobre) desc, p.id collate "C"
         limit v_limite
      ) c
     order by 1;
end
$$;

revoke all on function acervo.recuperar_por_grafo(integer, integer, integer) from public;
revoke all on function acervo.recuperar_por_grafo(integer, integer, integer) from jnf_app, jnf_carga;
grant execute on function acervo.recuperar_por_grafo(integer, integer, integer) to jnf_assistente;

-- ───────────────────────── autoverificação: falha alto se algum privilégio ficou fora da matriz (D-33) ─────────────────────────
--
--   - a função: `security definer`, caminho de busca fixo em pg_catalog, dono que não é papel da aplicação, executável só pelo dono e pelo
--     `jnf_assistente` (nem PUBLIC, nem o aplicativo, nem a carga);
--   - o Assistente sem NENHUM privilégio, nem em coluna, em qualquer relação de `conteudo` e em qualquer `acervo.mapa_*` (tabela ou visão), e sem
--     uso do esquema `conteudo`: a função é a única porta para o grafo curado;
--   - nenhum dos três papéis da aplicação é membro de papel algum (herança ou `SET ROLE`, inclusive pg_read_all_data).
do $$
declare
  r record;
  v_fn regprocedure := 'acervo.recuperar_por_grafo(integer,integer,integer)'::regprocedure;
  v_dono oid;
  v_definer boolean;
  v_config text[];
  papeis_da_aplicacao oid[] := array['jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid];
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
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

  select p.proowner, p.prosecdef, p.proconfig into v_dono, v_definer, v_config from pg_proc p where p.oid = v_fn;
  if v_definer is not true or v_config is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: recuperar_por_grafo precisa ser security definer com search_path fixo';
  end if;
  if v_dono = any (papeis_da_aplicacao) then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: recuperar_por_grafo tem dono que e papel da aplicacao';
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
        message = format('privilegio fora da matriz: recuperar_por_grafo executavel por %s', r.quem);
    end if;
  end loop;
  if has_function_privilege('jnf_app', v_fn, 'execute') or has_function_privilege('jnf_carga', v_fn, 'execute')
     or not has_function_privilege('jnf_assistente', v_fn, 'execute') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: recuperar_por_grafo so o jnf_assistente executa';
  end if;

  if has_schema_privilege('jnf_assistente', 'conteudo', 'usage,create') then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: esquema conteudo, papel jnf_assistente';
  end if;

  for r in
    select cl.oid, cl.relname, n.nspname
      from pg_class cl
      join pg_namespace n on n.oid = cl.relnamespace
     where cl.relkind in ('r', 'p', 'v', 'm', 'f')
       and (n.nspname = 'conteudo' or (n.nspname = 'acervo' and cl.relname like 'mapa\_%'))
     order by n.nspname, cl.relname
  loop
    if has_table_privilege('jnf_assistente', r.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_assistente', r.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s, papel jnf_assistente', r.nspname, r.relname);
    end if;
  end loop;
end
$$;
