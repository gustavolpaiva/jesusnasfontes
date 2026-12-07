-- 0054 — Acervo: `acervo.recuperar_vetor` só considera o vetor do texto ATUAL do parágrafo (correção pós-Codex do plano 04-15; ASST-01, ASST-04).
-- Idempotente. Sem segredo. Sem objeto novo: só redefine a função criada pela 0047, que continua IMUTÁVEL (migração aplicada nunca se edita:
-- o executor guarda o checksum de cada arquivo e interrompe o build se um já aplicado mudar). O número 0052 está reservado a outro plano (04-31a);
-- o executor aplica fora de ordem (com aviso), então a lacuna não atrapalha.
--
-- Vetor obsoleto: se o texto do parágrafo foi editado depois da vetorização, o vetor gravado descreve o texto antigo; selecionar o texto novo
-- por ele devolveria distância sem relação com o conteúdo. Por isso a função só considera o vetor cujo `texto_sha256` é o sha256 do texto atual
-- do parágrafo (UTF-8, hexadecimal minúsculo: a mesma definição de scripts/assistente/vetorizar.ts e do check da tabela). O hash usa só objetos
-- de `pg_catalog`, então o caminho de busca fixo da função continua valendo. A carga que revetoriza (upsert com o sha novo) traz o parágrafo de volta.
--
-- O resto da função é o da 0047, sem mudança: visibilidade derivada da cadeia real parágrafo → seção → Fonte, só Fonte integral publicada, só
-- identificadores e distância. Os privilégios são REPETIDOS aqui, exatos: `create or replace` preserva o ACL de uma função que já existe, mas a
-- repetição garante o estado também num banco onde a função tenha sido recriada. Matriz: tests/support/matriz-privilegios/assistente-vetor.ts.
--
-- Códigos de erro (iguais aos da 0047): 22023 vetor de consulta com dimensão diferente de 1024; 55000 extensão ausente ou fora do esquema public.

-- ───────────────────────── a extensão é do dono: falha alto e cedo (como a 0047) ─────────────────────────

do $$
declare
  v_esquema text;
begin
  select e.extnamespace::regnamespace::text into v_esquema from pg_extension e where e.extname = 'vector';
  if v_esquema is null then
    raise exception using errcode = '55000', message = 'extensão vector ausente: rode o bootstrap do dono';
  end if;
  if v_esquema <> 'public' or to_regtype('public.halfvec') is null then
    raise exception using errcode = '55000', message = 'extensão vector fora do esquema public: rode o bootstrap do dono';
  end if;
  if to_regclass('acervo.assistente_vetor') is null then
    raise exception using errcode = '55000', message = 'acervo.assistente_vetor ausente: a migração 0047 precisa estar aplicada';
  end if;
end
$$;

-- ───────────────────────── a busca exata, agora sem vetor obsoleto ─────────────────────────

create or replace function acervo.recuperar_vetor(p_v public.halfvec, p_modelo text, p_limite integer)
returns table (pos bigint, paragrafo_id text, fonte_id uuid, distancia double precision)
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  v_limite integer := greatest(0, least(coalesce(p_limite, 20), 50));
begin
  if p_v is null or p_modelo is null or v_limite = 0 then
    return;
  end if;
  if public.vector_dims(p_v) <> 1024 then
    raise exception using errcode = '22023', message = 'dimensao do vetor de consulta diferente de 1024';
  end if;
  if public.l2_norm(p_v) = 0 then
    return;
  end if;
  return query
    select (row_number() over (order by c.dist, c.pid))::bigint, c.pid, c.fid, c.dist
      from (
        select vt.paragrafo_id as pid, f.id as fid, (vt.v operator(public.<=>) p_v) as dist
          from acervo.assistente_vetor vt
          join acervo.fonte_paragrafo p on p.id = vt.paragrafo_id
          join acervo.fonte_secao s on s.id = p.secao_id
          join acervo.fonte f on f.id = s.fonte_id and f.id = vt.fonte_id
         where vt.modelo = p_modelo
           and f.tipo_texto = 'integral' and f.publicada
           -- Vetor obsoleto nunca recupera: o sha gravado tem de ser o do texto ATUAL do parágrafo (sha256 do UTF-8, em hexadecimal minúsculo,
           -- a mesma definição de scripts/assistente/vetorizar.ts). Parágrafo editado no painel fica fora da busca até a carga revetorizar.
           and vt.texto_sha256 = encode(pg_catalog.sha256(pg_catalog.convert_to(p.texto, 'UTF8')), 'hex')
         order by dist, pid
         limit v_limite
      ) c
     order by 1;
end
$$;

revoke all on function acervo.recuperar_vetor(public.halfvec, text, integer) from public;
revoke all on function acervo.recuperar_vetor(public.halfvec, text, integer) from jnf_app, jnf_carga;
grant execute on function acervo.recuperar_vetor(public.halfvec, text, integer) to jnf_assistente;

-- ───────────────────────── autoverificação: falha alto se a função ficou fora da matriz ou sem o filtro (D-33) ─────────────────────────
--
--   - a função: `security definer`, caminho de busca fixo em pg_catalog, dono que não é papel da aplicação, executável só pelo dono e pelo
--     `jnf_assistente`, e com o filtro do sha no corpo (a definição antiga da 0047 não passa);
--   - nenhum dos três papéis da aplicação é membro de papel algum (herança ou `SET ROLE`, inclusive pg_read_all_data).
do $$
declare
  r record;
  v_fn regprocedure := 'acervo.recuperar_vetor(public.halfvec,text,integer)'::regprocedure;
  v_dono oid;
  v_definer boolean;
  v_config text[];
  v_corpo text;
  papeis_da_aplicacao oid[] := array['jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid];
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

  select p.proowner, p.prosecdef, p.proconfig, p.prosrc into v_dono, v_definer, v_config, v_corpo from pg_proc p where p.oid = v_fn;
  if v_definer is not true or v_config is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: recuperar_vetor precisa ser security definer com search_path fixo';
  end if;
  if v_dono = any (papeis_da_aplicacao) then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: recuperar_vetor tem dono que e papel da aplicacao';
  end if;
  if position('vt.texto_sha256 = encode(pg_catalog.sha256(pg_catalog.convert_to(p.texto' in v_corpo) = 0 then
    raise exception using errcode = '55000', message = 'recuperar_vetor sem o filtro de vetor obsoleto (sha do texto atual)';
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
        message = format('privilegio fora da matriz: recuperar_vetor executavel por %s', r.quem);
    end if;
  end loop;
  if has_function_privilege('jnf_app', v_fn, 'execute') or has_function_privilege('jnf_carga', v_fn, 'execute')
     or not has_function_privilege('jnf_assistente', v_fn, 'execute') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: recuperar_vetor so o jnf_assistente executa';
  end if;
end
$$;
