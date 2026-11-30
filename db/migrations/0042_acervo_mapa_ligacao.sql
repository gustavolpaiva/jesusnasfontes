-- 0042 — Acervo: a Ligação do Mapa, com origem e estado de revisão, e a visão de Fontes por Passagem (plano 03-05, D-06, D-16, D-17 e D-33;
-- MAPA-04, MAPA-05, MAPA-08 e MAPA-09).
-- Idempotente. Sem segredo. Sem criar esquema: a Ligação mora em `acervo` (D-33). A 0039 já está aplicada e não é editada: a varredura dela
-- (todo `mapa_*`) aceita esta tabela porque o desenho de privilégios daqui é o mesmo (o aplicativo só lê, a carga tem DML, o Assistente nada).
--
-- O contrato que esta migração fixa:
--   1. "Extraída" e "inferida" nunca se confundem: a restrição `mapa_ligacao_extraida_nao_revisada` impede estado de revisão em Ligação
--      extraída (só a inferida passa pela revisão do Admin, D-17). O estado é da LINHA, nunca DELETE (D-06): `removida` esconde a linha do
--      Estudante e a carga não a ressuscita (plano 03-18).
--   2. O Estudante lê só `exibir and estado_revisao <> 'removida'`. O Admin com segundo fator (`acervo.exigir_admin_mfa`, padrão da 0020) lê
--      tudo. A carga escreve tudo. O Assistente não lê nada antes do portão da Fase 4 (D-35). O aplicativo NUNCA escreve na tabela: o estado de
--      revisão só muda pela função do plano 03-06 (`security definer` do dono, que ignora a política porque a tabela não é `force`).
--   3. `conteudo_hash` é GERADO pelo banco (SHA-256 em hexadecimal) sobre tipo, as duas pontas, origem, conjunto ou método, estado de revisão e
--      `exibir`; não cobre `votos`, a versão do dado, a data de revisão nem o valor anterior. Amarra a decisão do Admin ao que ele viu: se a
--      linha mudou desde a leitura, o hash mudou e a função de revisão recusa (40001). Cada campo de texto entra com o comprimento na frente e
--      o nulo é marcado à parte, então dois conteúdos diferentes nunca viram a mesma sequência de bytes.
--   4. A ligação Fonte-Passagem NÃO é copiada para a tabela: é uma VISÃO `security_invoker` sobre as Citações (D-16). Ela herda a visibilidade
--      e o estado de aprovação delas sozinha e nunca fica velha quando a aprovação muda. Devolve só a Citação aprovada por Admin ou publicada
--      como revisada por IA (a 0037), e diz qual das duas (`situacao`): a tela usa o rótulo certo, nunca "extraída" lisa.
--
-- O bootstrap dá, a TODA tabela ou visão nova do `acervo` criada por jnf_migra, `select` ao jnf_app, DML ao jnf_carga e `select` ao
-- jnf_assistente (scripts/db/bootstrap-papeis.ts:25-41). Aqui o revoke é explícito, por objeto, e o bloco do fim FALHA ALTO se algum
-- privilégio, política ou posse ficou fora da matriz (a falha vira pendência do dono, nunca contorno). A matriz testada vive em
-- tests/support/matriz-privilegios/ligacao.ts.

-- ───────────────────────── o hash do conteúdo ─────────────────────────

-- `convert_to` é STABLE no Postgres (depende de codificação), e coluna gerada só aceita expressão IMMUTABLE. O destino é sempre 'UTF8' e a
-- função não lê tabela nem configuração, então a promessa de imutabilidade vale; o teste prova que o hash é determinístico e sem ambiguidade.
-- Texto entra como `<comprimento>:<texto>` e o nulo como `-`: `xy|z` e `x|yz` não colidem, e nulo não se confunde com texto vazio.
create or replace function acervo.mapa_ligacao_hash(
  p_tipo text, p_a_inicio integer, p_a_fim integer, p_b_tipo text, p_b_id text, p_b_inicio integer, p_b_fim integer,
  p_origem text, p_conjunto text, p_estado text, p_exibir boolean
) returns text
language sql immutable parallel safe
set search_path = pg_catalog
as $$
  select encode(sha256(convert_to(
    concat_ws('|',
      case when p_tipo is null then '-' else char_length(p_tipo)::text || ':' || p_tipo end,
      case when p_a_inicio is null then '-' else p_a_inicio::text end,
      case when p_a_fim is null then '-' else p_a_fim::text end,
      case when p_b_tipo is null then '-' else char_length(p_b_tipo)::text || ':' || p_b_tipo end,
      case when p_b_id is null then '-' else char_length(p_b_id)::text || ':' || p_b_id end,
      case when p_b_inicio is null then '-' else p_b_inicio::text end,
      case when p_b_fim is null then '-' else p_b_fim::text end,
      case when p_origem is null then '-' else char_length(p_origem)::text || ':' || p_origem end,
      case when p_conjunto is null then '-' else char_length(p_conjunto)::text || ':' || p_conjunto end,
      case when p_estado is null then '-' else char_length(p_estado)::text || ':' || p_estado end,
      case when p_exibir is null then '-' when p_exibir then 't' else 'f' end),
    'UTF8')), 'hex')
$$;

-- Só a carga a executa (ela escreve a linha, e a coluna gerada roda com o privilégio de quem escreve). O aplicativo nunca escreve a tabela,
-- e a função do plano 03-06 roda como dono.
revoke all on function acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean) from public;
revoke all on function acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean)
  from jnf_app, jnf_assistente;
grant execute on function acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean)
  to jnf_carga;

-- ───────────────────────── a Ligação ─────────────────────────

-- A ponta A é sempre uma Passagem (intervalo de chaves de versículo BBCCCVVV, D-17). A ponta B é outra Passagem ou um nó (Pessoa, Lugar, Tema
-- ou seção de Robertson). `chave_natural` é a identidade que a carga calcula (tipo, A, B, conjunto ou método) e NUNCA muda com a revisão:
-- "corrigir" troca o alvo e deixa a chave, para a carga reencontrar a linha corrigida e recusá-la em vez de recriar a original (plano 03-18).
-- Nenhuma coluna guarda quem revisou (D-04) nem data de negócio (MAPA-11): `revisado_em` é o momento da revisão, `criado_em` o da carga.
create table if not exists acervo.mapa_ligacao (
  id uuid primary key default gen_random_uuid(),
  tipo text not null,
  a_inicio integer not null,
  a_fim integer not null,
  b_tipo text not null,
  b_id text null,
  b_inicio integer null,
  b_fim integer null,
  origem text not null,
  conjunto_ou_metodo text not null,
  versao_do_dado text not null,
  votos integer null,
  evento_id text null references acervo.mapa_evento (id),
  estado_revisao text not null default 'nao_revisada',
  revisado_em timestamptz null,
  valor_anterior jsonb null,
  exibir boolean not null,
  chave_natural text not null,
  criado_em timestamptz not null default now(),
  conteudo_hash text generated always as (
    acervo.mapa_ligacao_hash(tipo, a_inicio, a_fim, b_tipo, b_id, b_inicio, b_fim, origem, conjunto_ou_metodo, estado_revisao, exibir)
  ) stored,
  constraint mapa_ligacao_tipo_valido
    check (tipo in ('paralela', 'referencia_cruzada', 'pessoa', 'lugar', 'tema')),
  constraint mapa_ligacao_b_tipo_valido
    check (b_tipo in ('passagem', 'pessoa', 'lugar', 'tema', 'pericope')),
  constraint mapa_ligacao_origem_valida
    check (origem in ('extraida', 'inferida')),
  constraint mapa_ligacao_estado_valido
    check (estado_revisao in ('nao_revisada', 'confirmada', 'corrigida', 'removida')),
  constraint mapa_ligacao_a_intervalo
    check (a_inicio <= a_fim),
  -- Ponta B que é Passagem tem intervalo inteiro e em ordem; a que é nó tem identificador.
  constraint mapa_ligacao_b_passagem_exige_intervalo
    check (b_tipo <> 'passagem' or (b_inicio is not null and b_fim is not null and b_inicio <= b_fim)),
  constraint mapa_ligacao_b_no_exige_id
    check (b_tipo = 'passagem' or b_id is not null),
  -- D-17: só a Ligação inferida passa pela revisão; a extraída é dado da origem e nasce e fica `nao_revisada`.
  constraint mapa_ligacao_extraida_nao_revisada
    check (origem <> 'extraida' or estado_revisao = 'nao_revisada'),
  -- D-16: confirmar, corrigir e remover carimbam o momento (nunca a pessoa).
  constraint mapa_ligacao_revisao_exige_data
    check (estado_revisao = 'nao_revisada' or revisado_em is not null),
  constraint mapa_ligacao_chave_natural_unica unique (chave_natural)
);

-- A consulta por Passagem (`a_inicio <= :fim and a_fim >= :inicio`), a consulta por nó e a fila do Admin (inferidas por estado).
create index if not exists mapa_ligacao_por_a on acervo.mapa_ligacao (a_inicio, a_fim);
create index if not exists mapa_ligacao_por_b on acervo.mapa_ligacao (b_tipo, b_id);
create index if not exists mapa_ligacao_por_estado on acervo.mapa_ligacao (tipo, estado_revisao, exibir);

-- ───────────────────────── concessões (D-33, D-35, T-03-09) ─────────────────────────

revoke all on acervo.mapa_ligacao from public;
-- O Assistente não lê nada do Mapa antes do portão da Fase 4.
revoke all on acervo.mapa_ligacao from jnf_assistente;
-- O aplicativo só lê (o que lê, a política de linha filtra); o estado de revisão só muda pela função do plano 03-06.
revoke insert, update, delete, truncate, references, trigger on acervo.mapa_ligacao from jnf_app;
-- A carga tem DML e nunca apaga a tabela inteira nem cria gatilho.
revoke truncate, references, trigger on acervo.mapa_ligacao from jnf_carga;

-- ───────────────────────── política de linha ─────────────────────────
-- Sem `force`: o dono (jnf_migra) mantém acesso, e é assim que a função de revisão do plano 03-06 (`security definer`) escreve o estado.

alter table acervo.mapa_ligacao enable row level security;

-- A carga escreve e lê tudo (precisa reencontrar a chave natural de linha oculta ou removida).
drop policy if exists carga_total on acervo.mapa_ligacao;
create policy carga_total on acervo.mapa_ligacao for all to jnf_carga using (true) with check (true);

-- O Estudante lê só o que é para exibir e não foi removido (T-03-08).
drop policy if exists estudante_ve on acervo.mapa_ligacao;
create policy estudante_ve on acervo.mapa_ligacao for select to jnf_app
  using (exibir and estado_revisao <> 'removida');

-- O Admin com segundo fator lê tudo, inclusive o oculto e o removido (a fila de revisão). A função é chamada em subconsulta escalar:
-- uma vez por consulta, nunca por linha. Mesmo molde de `so_admin` (0020).
drop policy if exists admin_ve on acervo.mapa_ligacao;
create policy admin_ve on acervo.mapa_ligacao for select to jnf_app
  using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null);

-- ───────────────────────── a visão Fonte-Passagem (D-16) ─────────────────────────

-- Uma linha por (Citação, Passagem do Estudo da Afirmação): a Fonte que sustenta a Afirmação de um Estudo que cobre a Passagem. Cobre as
-- Citações cujo alvo é um parágrafo de Fonte ou um item de ficha; a Citação cujo alvo é uma Passagem bíblica não é Fonte e fica de fora.
-- `security_invoker`: as políticas de `citacao`, `fonte`, `fonte_secao`, `fonte_paragrafo`, `ficha_item` valem para QUEM consulta. O filtro
-- por `aprovacao_vale` ou `publicacao_ia_vale` vale também para o Admin com segundo fator (que, pela política de `citacao`, enxergaria a
-- Citação não aprovada): a visão nunca mostra Citação sem aprovação nem marca válida.
-- `situacao`: `aprovada` quando há aprovação humana válida (ela vence, 0037); `revisada_por_ia` quando só a marca da carga vale.
create or replace view acervo.mapa_ligacao_fonte with (security_invoker = true) as
select c.id as citacao_id,
       a.id as afirmacao_id,
       a.estudo_id,
       o.id as fonte_id,
       o.slug as fonte_slug,
       o.titulo as fonte_titulo,
       s.id as secao_id,
       s.titulo as secao_titulo,
       ep.versiculo_inicio as passagem_inicio,
       ep.versiculo_fim as passagem_fim,
       case when acervo.aprovacao_vale(a.id) then 'aprovada' else 'revisada_por_ia' end as situacao
  from acervo.citacao c
  join acervo.afirmacao a on a.id = c.afirmacao_id
  join conteudo.estudo_passagem ep on ep.estudo_id = a.estudo_id
  left join acervo.fonte_paragrafo p on p.id = c.fonte_paragrafo_id
  left join acervo.fonte_secao s on s.id = p.secao_id
  left join acervo.ficha_item fi on fi.id = c.ficha_item_id
  join acervo.fonte o on o.id = coalesce(s.fonte_id, fi.ficha_id)
 where acervo.aprovacao_vale(a.id) or acervo.publicacao_ia_vale(a.id);

revoke all on acervo.mapa_ligacao_fonte from public;
revoke all on acervo.mapa_ligacao_fonte from jnf_assistente, jnf_carga;
revoke insert, update, delete, truncate, references, trigger on acervo.mapa_ligacao_fonte from jnf_app;
grant select on acervo.mapa_ligacao_fonte to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Percorre a Ligação, a visão e a função do hash, e falha alto, com objeto e papel na mensagem e nunca valor nenhum, se algum privilégio,
-- política ou posse ficou fora da matriz. Os privilégios contam também o que veio do papel PUBLIC e da posse. O escopo é de propósito só
-- estes objetos: outro plano do Mapa pode ter uma tabela com outro desenho, e a varredura de todo `mapa_*` é a da 0039. A guarda permanente
-- é a matriz testada (tests/support/matriz-privilegios/ligacao.ts).
--   - o Assistente não tem NENHUM privilégio na Ligação nem na visão, nem em coluna, nem executa a função;
--   - o aplicativo só lê, na tabela inteira e na visão: nenhuma escrita, nem em coluna, nem REFERENCES, TRIGGER, TRUNCATE ou MAINTAIN;
--   - a carga tem DML completo na Ligação e nada além; não lê a visão;
--   - a Ligação tem política de linha ligada e NÃO forçada, e exatamente as três políticas deste arquivo, todas permissivas, com os papéis, o
--     comando e a condição `using` (e o `with check`) IGUAIS aos deste arquivo, texto por texto (uma política a mais, ou trocada, libera `exibir = false` ao Estudante ou a Ligação removida à carga);
--   - a visão é `security_invoker` (sem isso leria como o dono e ignoraria as políticas de Citação);
--   - nenhum dos três papéis é dono do banco, do esquema `acervo`, da tabela, da visão nem da função (o dono reconcede a si mesmo qualquer
--     privilégio), nenhum tem atributo de papel que dispensa a matriz, nenhum tem `WITH GRANT OPTION`, e nenhum é membro de papel algum.
do $$
declare
  t record;
  r record;
  papel text;
  dono regrole;
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  com_opcao text := 'select with grant option,insert with grant option,update with grant option,delete with grant option,'
    || 'truncate with grant option,references with grant option,trigger with grant option'
    || case when current_setting('server_version_num')::integer >= 170000 then ',maintain with grant option' else '' end;
  nomes_das_politicas text[] := array['admin_ve', 'carga_total', 'estudante_ve'];
  funcao regprocedure := 'acervo.mapa_ligacao_hash(text, integer, integer, text, text, integer, integer, text, text, text, boolean)'::regprocedure;
  opcoes text[];
  v_valida boolean;
begin
  -- Papéis alcançáveis: quem é membro de outro papel (mesmo sem herdar, basta `SET ROLE`) ganha os privilégios dele.
  for r in
    select m.member::regrole::text as de, m.roleid::regrole::text as para
      from pg_auth_members m
     where m.member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)
     order by 1, 2
  loop
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e membro do papel %s', r.de, r.para);
  end loop;

  -- Atributos de papel que dispensam toda a matriz.
  for r in
    select o.rolname, o.rolsuper, o.rolcreaterole, o.rolcreatedb, o.rolbypassrls, o.rolreplication
      from pg_roles o
     where o.rolname in ('jnf_app', 'jnf_carga', 'jnf_assistente')
     order by o.rolname
  loop
    if r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolbypassrls or r.rolreplication then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s tem atributo de papel proibido (superusuario, criar papel, criar banco, ignorar politica de linha ou replicacao)', r.rolname);
    end if;
  end loop;

  select d.datdba::regrole into dono from pg_database d where d.datname = current_database();
  if dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: banco %s, papel %s e dono do banco', current_database(), dono);
  end if;

  select n.nspowner::regrole into dono from pg_namespace n where n.oid = 'acervo'::regnamespace;
  if dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: esquema acervo, papel %s e dono do esquema', dono);
  end if;

  -- Os dois objetos de relação existem (a verificação não passa em silêncio por objeto ausente).
  if (select count(*) from pg_class cl
       where cl.relnamespace = 'acervo'::regnamespace
         and ((cl.relname = 'mapa_ligacao' and cl.relkind = 'r')
              or (cl.relname = 'mapa_ligacao_fonte' and cl.relkind = 'v'))) <> 2 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: a Ligacao ou a visao de Fontes esta ausente, nada foi verificado';
  end if;

  for t in
    select cl.oid, cl.relname, cl.relkind, cl.relrowsecurity, cl.relforcerowsecurity, cl.reloptions, cl.relowner::regrole as dono
      from pg_class cl
     where cl.relnamespace = 'acervo'::regnamespace
       and cl.relname in ('mapa_ligacao', 'mapa_ligacao_fonte')
     order by cl.relname
  loop
    -- Posse e opção de repasse: nenhum dos três papéis é dono do objeto nem pode conceder privilégio nele (relação ou coluna).
    if t.dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, papel %s e dono da tabela', t.relname, t.dono);
    end if;
    foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
      if has_table_privilege(papel, t.oid, com_opcao)
         or has_any_column_privilege(papel, t.oid,
              'select with grant option,insert with grant option,update with grant option,references with grant option') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel %s com opcao de repasse (grant option)', t.relname, papel);
      end if;
    end loop;

    -- O Assistente: nenhum privilégio, nem em coluna.
    if has_table_privilege('jnf_assistente', t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_assistente', t.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, papel %s', t.relname, 'jnf_assistente');
    end if;

    -- O aplicativo só lê, na relação inteira.
    if not has_table_privilege('jnf_app', t.oid, 'select')
       or has_table_privilege('jnf_app', t.oid, 'insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_app', t.oid, 'insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, papel %s', t.relname, 'jnf_app');
    end if;

    if t.relname = 'mapa_ligacao' then
      -- A carga tem DML completo e nada além (nunca apaga a tabela inteira nem cria gatilho).
      if not has_table_privilege('jnf_carga', t.oid, 'select')
         or not has_table_privilege('jnf_carga', t.oid, 'insert')
         or not has_table_privilege('jnf_carga', t.oid, 'update')
         or not has_table_privilege('jnf_carga', t.oid, 'delete')
         or has_table_privilege('jnf_carga', t.oid, 'truncate,references,trigger' || manutencao)
         or has_any_column_privilege('jnf_carga', t.oid, 'references') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel %s', t.relname, 'jnf_carga');
      end if;

      -- Política de linha ligada e não forçada: desligada, o Estudante leria `exibir = false` e as removidas; forçada, as funções do dono
      -- (plano 03-06) perderiam o acesso.
      if not t.relrowsecurity or t.relforcerowsecurity then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: tabela %s sem politica de linha ligada e nao forcada', t.relname);
      end if;

      -- Exatamente as três políticas, permissivas, com papel e condição certos.
      for r in
        select p.polname, p.polcmd, p.polpermissive, p.polroles, pg_get_expr(p.polqual, p.polrelid) as usando,
               pg_get_expr(p.polwithcheck, p.polrelid) as com_check
          from pg_policy p where p.polrelid = t.oid order by p.polname
      loop
        if r.polname <> all (nomes_das_politicas) or not r.polpermissive then
          raise exception using errcode = '42501',
            message = format('privilegio fora da matriz: tabela %s com politica %s que nao e da matriz', t.relname, r.polname);
        end if;
        -- Cada política, por inteiro e sem nenhum campo nulo passando por válido: o papel, o comando, a condição `using` e o `with check`.
        -- A condição é o texto EXATO que o `pg_get_expr` do Postgres 17 devolve para o `create policy` deste arquivo, com maiúsculas, literais
        -- e parênteses como estão (normalizar apagaria parêntese ou caixa DENTRO de um literal e aceitaria `'re(movida)'`). Política sem
        -- `using` (condição nula) NUNCA é válida: comparação com nulo dá nulo, por isso o `coalesce(..., false)`. Se uma versão futura do
        -- Postgres reescrever a condição de outro jeito, a migração falha alto aqui e a atualização desta linha é decisão consciente.
        v_valida := coalesce(
          case r.polname
            when 'carga_total' then
              r.polcmd = '*' and r.polroles = array['jnf_carga'::regrole::oid]
              and r.usando = 'true' and r.com_check = 'true'
            when 'estudante_ve' then
              r.polcmd = 'r' and r.polroles = array['jnf_app'::regrole::oid] and r.com_check is null
              and r.usando = '(exibir AND (estado_revisao <> ''removida''::text))'
            when 'admin_ve' then
              r.polcmd = 'r' and r.polroles = array['jnf_app'::regrole::oid] and r.com_check is null
              and r.usando = '(( SELECT acervo.exigir_admin_mfa((NULLIF(current_setting(''app.sessao_admin''::text, true), ''''::text))::uuid) AS exigir_admin_mfa) IS NOT NULL)'
            else false
          end, false);
        if not v_valida then
          raise exception using errcode = '42501',
            message = format('privilegio fora da matriz: tabela %s, politica %s alterada', t.relname, r.polname);
        end if;
      end loop;
      if (select count(*) from pg_policy p where p.polrelid = t.oid) <> 3 then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: tabela %s sem as tres politicas da matriz', t.relname);
      end if;
    else
      -- A visão: a carga não a lê; ela é `security_invoker`.
      if has_table_privilege('jnf_carga', t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
         or has_any_column_privilege('jnf_carga', t.oid, 'select,insert,update,references') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s, papel %s', t.relname, 'jnf_carga');
      end if;
      opcoes := coalesce(t.reloptions, array[]::text[]);
      if not ('security_invoker=true' = any (opcoes) or 'security_invoker=on' = any (opcoes)) then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: visao %s sem security_invoker (leria como o dono e ignoraria as politicas das Citacoes)', t.relname);
      end if;
    end if;
  end loop;

  -- A função do hash: só a carga a executa, e nenhum dos três papéis é dono dela.
  select p.proowner::regrole into dono from pg_proc p where p.oid = funcao;
  if dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: funcao mapa_ligacao_hash, papel %s e dono da funcao', dono);
  end if;
  if has_function_privilege('jnf_assistente', funcao, 'execute') or has_function_privilege('jnf_app', funcao, 'execute')
     or not has_function_privilege('jnf_carga', funcao, 'execute') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: funcao mapa_ligacao_hash com execucao fora da carga';
  end if;
  -- Nenhum dos três repassa a execução (a carga a executa, mas não a concede a outro papel).
  foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
    if has_function_privilege(papel, funcao, 'execute with grant option') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: funcao mapa_ligacao_hash, papel %s com opcao de repasse (grant option)', papel);
    end if;
  end loop;
end
$$;
