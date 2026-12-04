-- 0047 — Acervo: os vetores dos parágrafos e a busca vetorial exata do Assistente (plano 04-15; ASST-01, ASST-04; D-35, D-37; AD-04).
-- Idempotente. Sem segredo. Sem esquema novo (D-33): a tabela mora em `acervo`, com o prefixo `assistente_`.
--
-- A extensão `vector` NÃO é criada aqui: é ato do bootstrap do dono (scripts/db/bootstrap-papeis.ts e o SQL colável de
-- scripts/db/gerar-bootstrap-sql.ts), como a `unaccent`. Em produção só o dono a instala, ANTES do deploy da Fase 4; sem ela esta migração
-- FALHA ALTO, logo no começo, com código 55000 e texto fixo, o build para e a produção segue na versão anterior. O tipo e o operador vivem no
-- esquema `public` (onde o bootstrap a põe) e são citados SEMPRE qualificados: a função abaixo tem o caminho de busca fixo em pg_catalog.
--
-- Um vetor `halfvec(1024)` por (parágrafo, modelo): metade do espaço do `vector` (cerca de 23 MB para os 11.003 parágrafos). A chave inclui o
-- modelo e a busca só compara com o mesmo modelo (Armadilha 6: vetores de modelos diferentes não vivem no mesmo espaço). `dim` e `texto_sha256`
-- tornam a carga idempotente e invalidam o vetor velho se o texto mudar: a carga compara o sha do texto atual com o gravado, e a própria
-- `acervo.recuperar_vetor` só considera o vetor cujo sha gravado é o do texto atual do parágrafo (correção pós-Codex do plano 04-15).
-- SEM índice, de propósito: com ~11 mil linhas a busca exata tem recall perfeito, sem a perda de recall que um índice aproximado teria sob o
-- filtro de visibilidade (pesquisa 04, Seção B). Só vetores de PARÁGRAFO DE FONTE INTEGRAL; nunca de ficha, revisada por IA ou não (D-35).
--
-- Visibilidade. A função é `security definer` do dono do esquema e ignora a política de linha; por isso filtra DENTRO dela, derivando a Fonte
-- do parágrafo pela cadeia real (parágrafo → seção → Fonte) e exigindo que ela seja a Fonte gravada no vetor: linha cuja `fonte_id` não bate
-- com a cadeia nunca volta. Devolve só IDENTIFICADORES e distância (nenhum texto, nenhum vetor); o texto sai depois, por JUNÇÃO como
-- `jnf_assistente`, com a política de linha valendo de novo (defesa em profundidade, como a 0045). Todo parágrafo devolvido é também legível
-- pelo aplicativo: os mesmos dois filtros da política `integral_publicada` (0017).
--
-- Privilégio (matriz em tests/support/matriz-privilegios/assistente-vetor.ts): o bootstrap dá por padrão `select` ao `jnf_app`, DML ao
-- `jnf_carga` e `select` ao `jnf_assistente` em TODA tabela nova do `acervo`. Aqui os três perdem tudo e a carga volta só com
-- `select, insert, update`. O Assistente só chega aos vetores por `acervo.recuperar_vetor` (execute só dele); o aplicativo, a ninguém.
-- Remover parágrafo é ato autorizado da carga do Acervo: a chave estrangeira em cascata leva o vetor junto, sem `delete` na tabela para papel algum.
--
-- Vetor obsoleto: se o texto do parágrafo foi editado depois da vetorização, o vetor gravado descreve o texto antigo; selecionar o texto novo
-- por ele devolveria distância sem relação com o conteúdo. Por isso a função só considera o vetor cujo `texto_sha256` é o sha256 do texto atual.
--
-- Códigos de erro de `acervo.recuperar_vetor`: 22023 vetor de consulta com dimensão diferente de 1024. Consulta nula, modelo nulo ou vetor zero
-- devolvem vazio; limite nulo vale 20, o teto é 50 e limite menor que 1 devolve vazio.

-- ───────────────────────── a extensão é do dono: falha alto e cedo ─────────────────────────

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
end
$$;

-- ───────────────────────── a tabela ─────────────────────────

create table if not exists acervo.assistente_vetor (
  paragrafo_id text not null references acervo.fonte_paragrafo (id) on delete cascade,
  modelo text not null,
  fonte_id uuid not null references acervo.fonte (id) on delete cascade,
  dim smallint not null,
  texto_sha256 text not null,
  v public.halfvec(1024) not null,
  atualizado_em timestamptz not null default now(),
  constraint assistente_vetor_pk primary key (paragrafo_id, modelo),
  constraint assistente_vetor_modelo_valido check (modelo ~ '^[!-~]{1,200}$'),
  constraint assistente_vetor_dim_valida check (dim = 1024),
  constraint assistente_vetor_sha_valido check (texto_sha256 ~ '^[0-9a-f]{64}$'),
  -- Vetor zero não tem direção: a distância de cosseno dele é indefinida (NaN) e envenenaria a ordem.
  constraint assistente_vetor_nao_nulo check (public.l2_norm(v) > 0)
);

-- O bootstrap deu `select` ao app e ao Assistente e DML à carga: tudo sai, e a carga volta só com o que precisa.
revoke all on table acervo.assistente_vetor from public;
revoke all on table acervo.assistente_vetor from jnf_app, jnf_carga, jnf_assistente;
grant select, insert, update on table acervo.assistente_vetor to jnf_carga;

-- ───────────────────────── a busca exata ─────────────────────────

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

-- ───────────────────────── autoverificação: falha alto se algum privilégio ficou fora da matriz (D-33) ─────────────────────────
--
--   - a tabela: o aplicativo e o Assistente sem NENHUM privilégio (nem em coluna), a carga com `select, insert, update` e nada além, PUBLIC
--     sem nada, e ninguém mais no ACL; o dono não é papel da aplicação;
--   - a função: `security definer`, caminho de busca fixo em pg_catalog, dono que não é papel da aplicação, executável só pelo dono e pelo
--     `jnf_assistente`;
--   - nenhum dos três papéis da aplicação é membro de papel algum (herança ou `SET ROLE`, inclusive pg_read_all_data).
do $$
declare
  r record;
  v_fn regprocedure := 'acervo.recuperar_vetor(public.halfvec,text,integer)'::regprocedure;
  v_tabela regclass := 'acervo.assistente_vetor'::regclass;
  v_dono oid;
  v_dono_tabela oid;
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

  select c.relowner into v_dono_tabela from pg_class c where c.oid = v_tabela;
  if v_dono_tabela = any (papeis_da_aplicacao) then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: assistente_vetor tem dono que e papel da aplicacao';
  end if;

  for r in
    select 'app'::text as chave, 'jnf_app'::regrole as papel
    union all select 'assistente', 'jnf_assistente'::regrole
  loop
    if has_table_privilege(r.papel, v_tabela, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege(r.papel, v_tabela, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela assistente_vetor, papel %s', r.papel::text);
    end if;
  end loop;

  if not has_table_privilege('jnf_carga', v_tabela, 'select')
     or not has_table_privilege('jnf_carga', v_tabela, 'insert')
     or not has_table_privilege('jnf_carga', v_tabela, 'update')
     or has_table_privilege('jnf_carga', v_tabela, 'delete,truncate,references,trigger' || manutencao)
     or has_any_column_privilege('jnf_carga', v_tabela, 'references') then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: tabela assistente_vetor, papel jnf_carga so escreve (select, insert, update)';
  end if;

  -- Quem aparece no ACL da tabela, inclusive PUBLIC (grantee 0): só o dono e a carga (e a coluna: nenhum ACL de coluna fora deles).
  for r in
    select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as quem, a.grantee
      from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
     where c.oid = v_tabela
    union
    select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, a.grantee
      from pg_attribute at, aclexplode(at.attacl) a
     where at.attrelid = v_tabela and at.attnum > 0 and not at.attisdropped and at.attacl is not null
    order by 1
  loop
    if r.grantee <> v_dono_tabela and r.grantee <> 'jnf_carga'::regrole then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela assistente_vetor concedida a %s', r.quem);
    end if;
  end loop;

  select p.proowner, p.prosecdef, p.proconfig into v_dono, v_definer, v_config from pg_proc p where p.oid = v_fn;
  if v_definer is not true or v_config is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: recuperar_vetor precisa ser security definer com search_path fixo';
  end if;
  if v_dono = any (papeis_da_aplicacao) then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: recuperar_vetor tem dono que e papel da aplicacao';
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
