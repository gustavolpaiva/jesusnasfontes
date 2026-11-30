-- 0041 — Acervo: o grego nos bastidores, as falas de Jesus e o dicionário palavra→lema (plano 03-04, D-10, D-11, D-12 e D-33; MAPA-02 e MAPA-03).
-- Idempotente. Sem segredo. Sem criar esquema: as tabelas moram em `acervo` (D-33). Nenhum texto grego de Fonte é exibido por esta camada
-- (D-11): o lema grego é chave interna; o que aparece ao Estudante é a transliteração e a glosa em português.
--
-- O bootstrap dá, a TODA tabela nova do `acervo` criada por jnf_migra, `select` ao jnf_app, DML ao jnf_carga e `select` ao jnf_assistente
-- (scripts/db/bootstrap-papeis.ts:25-41). Aqui o Assistente não lê nada antes do portão da Fase 4 (D-35): o revoke é explícito, por tabela,
-- e o bloco do fim FALHA ALTO se algum privilégio ficou fora da matriz (a falha vira pendência do dono, nunca contorno).
-- O aplicativo só lê; a carga tem DML e nunca TRUNCATE, REFERENCES, TRIGGER nem MAINTAIN. A matriz testada vive em
-- tests/support/matriz-privilegios/grego.ts.
--
-- Chaves do texto: `versiculo_id` é a chave BBCCCVVV de `acervo.versiculo` (D-17). O lema é o lema grego em NFC; a restrição o garante
-- porque duas grafias do mesmo lema (tonos U+03AC e oxia U+1F71, por exemplo) seriam duas linhas e duas contagens (D-11).

-- ───────────────────────── o lema e o que o liga ao texto ─────────────────────────

-- `id` é o lema grego em NFC (nunca exibido). `transliteracao` é o que o Estudante vê (SBL simplificada, sem acento, sem diacrítico);
-- a carga a gera por função e a confere contra a tabela de referência. `glosa_pt` é a glosa em português, escrita pelo dicionário (D-12).
create table if not exists acervo.mapa_lema (
  id text primary key,
  transliteracao text not null,
  glosa_pt text null,
  constraint mapa_lema_id_nfc check (id = normalize(id, nfc)),
  constraint mapa_lema_transliteracao_formato check (transliteracao ~ '^[a-z]+(-[a-z]+)*$')
);

-- Que lema ocorre em que versículo (do grego crítico, MACULA). Um versículo tem vários lemas e um lema ocorre em vários versículos.
create table if not exists acervo.mapa_versiculo_lema (
  versiculo_id integer not null references acervo.versiculo (id),
  lema_id text not null references acervo.mapa_lema (id),
  primary key (versiculo_id, lema_id)
);

create index if not exists mapa_versiculo_lema_por_lema
  on acervo.mapa_versiculo_lema (lema_id);

-- ───────────────────────── falas de Jesus (D-10) ─────────────────────────

-- A unidade é o versículo. `parcial` é versículo em que a fala de Jesus começa ou termina no meio (a tela avisa "marcação aproximada").
create table if not exists acervo.mapa_fala (
  versiculo_id integer primary key references acervo.versiculo (id),
  estado text not null,
  constraint mapa_fala_estado_valido check (estado in ('jesus', 'parcial', 'nao'))
);

-- ───────────────────────── dicionário palavra→lema (D-12) ─────────────────────────

-- "Família de lexemas → lemas candidatos". `lexema` é o que `to_tsvector('public.pt_unaccent', palavra)` produz: minúsculo, sem acento, sem
-- espaço (por isso "Amor", "amores" e "amôr" colapsam na busca). O parser mantém o hífen e as partes de palavra composta ("bem-aventur",
-- "chamou-"): medido nos 3.177 lexemas distintos do texto dos quatro evangelhos (Neon dev, 29/11/2026), todos cabem em a-z, 0-9 e hífen. `cobertura` é a fração (0 a 1) dos versículos achados pela família que
-- têm esse lema; a família só entra com cobertura mínima (medida pelo plano da carga).
create table if not exists acervo.mapa_dicionario (
  familia_id text not null,
  lexema text not null,
  lema_id text not null references acervo.mapa_lema (id),
  cobertura numeric not null,
  primary key (familia_id, lexema, lema_id),
  constraint mapa_dicionario_familia_formato check (familia_id ~ '^[a-z0-9_-]+$'),
  constraint mapa_dicionario_lexema_formato check (lexema ~ '^[a-z0-9-]+$'),
  constraint mapa_dicionario_cobertura_faixa check (cobertura >= 0 and cobertura <= 1)
);

create index if not exists mapa_dicionario_por_lexema
  on acervo.mapa_dicionario (lexema);

-- ───────────────────────── o grego ausente ─────────────────────────

-- Versículo dos evangelhos que o grego crítico não traz (lista fechada, Pitfall 5): a tela diz "sem distinção grega" em vez de errar.
create table if not exists acervo.mapa_grego_ausente (
  versiculo_id integer primary key references acervo.versiculo (id)
);

-- ───────────────────────── concessões (D-33, D-35) ─────────────────────────

-- O Assistente não lê nada do Mapa antes do portão da Fase 4.
revoke all on acervo.mapa_lema from jnf_assistente;
revoke all on acervo.mapa_versiculo_lema from jnf_assistente;
revoke all on acervo.mapa_fala from jnf_assistente;
revoke all on acervo.mapa_dicionario from jnf_assistente;
revoke all on acervo.mapa_grego_ausente from jnf_assistente;

-- ───────────────────────── autoverificação ─────────────────────────

-- Percorre as CINCO tabelas desta migração e falha alto, com tabela e papel na mensagem e nunca valor nenhum, se algum privilégio ficou
-- fora da matriz. Os privilégios contam também o que veio do papel PUBLIC e da posse da tabela. O escopo é de propósito só estas
-- cinco: outro plano do Mapa pode ter uma tabela com outro desenho (por exemplo, escrita pelo aplicativo), e uma verificação que varresse
-- todo `mapa_*` o reprovaria daqui. A guarda permanente é a matriz testada (tests/support/matriz-privilegios/grego.ts).
--   - o Assistente não tem NENHUM privilégio em tabela do grego, nem em coluna;
--   - o aplicativo só lê: select na tabela inteira e nenhuma escrita, nem em coluna, nem REFERENCES, TRIGGER, TRUNCATE ou MAINTAIN;
--   - a carga tem DML completo e nunca TRUNCATE, REFERENCES (tabela ou coluna), TRIGGER nem MAINTAIN;
--   - o privilégio MAINTAIN (LOCK TABLE, VACUUM, ANALYZE, REINDEX) só existe do PostgreSQL 17 em diante;
--   - nenhum dos três é dono do banco nem do esquema `acervo` (apagariam tudo com `drop database` ou `drop schema ... cascade`) e nenhum
--     tem atributo de papel que dispensa a matriz (superusuário, criar papel, criar banco, ignorar política de linha, replicação);
--   - nenhum dos três é dono da tabela (o dono reconcede a si mesmo qualquer privilégio, mesmo depois de um revoke) nem tem privilégio
--     `WITH GRANT OPTION` (com ele o aplicativo concederia leitura ao Assistente);
--   - nenhum dos três papéis da aplicação é membro de papel algum (`SET ROLE` ou herança, inclusive pg_read_all_data e pg_write_all_data).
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

  -- Atributos de papel que dispensam toda a matriz: superusuário, criar papel (concede o que o criador tem), criar banco, ignorar a
  -- política de linha (o Assistente leria Fonte não publicada e ficha sem verificação) e replicação (lê todo o banco).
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

  -- O dono do banco o apaga inteiro (`drop database`, conectado a outro banco), tabelas inclusive.
  select d.datdba::regrole into dono from pg_database d where d.datname = current_database();
  if dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: banco %s, papel %s e dono do banco', current_database(), dono);
  end if;

  -- O dono do esquema `acervo` apaga as cinco tabelas com `drop schema acervo cascade`, seja qual for o dono delas.
  select n.nspowner::regrole into dono from pg_namespace n where n.oid = 'acervo'::regnamespace;
  if dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: esquema acervo, papel %s e dono do esquema', dono);
  end if;

  for t in
    select cl.oid, cl.relname
      from pg_class cl
     where cl.relnamespace = 'acervo'::regnamespace
       and cl.relkind in ('r', 'p')
       and cl.relname in ('mapa_lema', 'mapa_versiculo_lema', 'mapa_fala', 'mapa_dicionario', 'mapa_grego_ausente')
     order by cl.relname
  loop
    -- Posse e opção de repasse: nenhum dos três papéis é dono da tabela nem pode conceder privilégio nela (tabela ou coluna).
    select c2.relowner::regrole into dono from pg_class c2 where c2.oid = t.oid;
    if dono in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s e dono da tabela', t.relname, dono);
    end if;
    foreach papel in array array['jnf_app', 'jnf_carga', 'jnf_assistente'] loop
      if has_table_privilege(papel, t.oid, com_opcao)
         or has_any_column_privilege(papel, t.oid,
              'select with grant option,insert with grant option,update with grant option,references with grant option') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: tabela %s, papel %s com opcao de repasse (grant option)', t.relname, papel);
      end if;
    end loop;

    -- O Assistente: nenhum privilégio, nem em coluna.
    if has_table_privilege('jnf_assistente', t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_assistente', t.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s', t.relname, 'jnf_assistente');
    end if;

    -- O aplicativo só lê, na tabela inteira.
    if not has_table_privilege('jnf_app', t.oid, 'select')
       or has_table_privilege('jnf_app', t.oid, 'insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_app', t.oid, 'insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s', t.relname, 'jnf_app');
    end if;

    -- A carga tem DML completo e nada além (nunca apaga a tabela inteira nem cria gatilho).
    if not has_table_privilege('jnf_carga', t.oid, 'select')
       or not has_table_privilege('jnf_carga', t.oid, 'insert')
       or not has_table_privilege('jnf_carga', t.oid, 'update')
       or not has_table_privilege('jnf_carga', t.oid, 'delete')
       or has_table_privilege('jnf_carga', t.oid, 'truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_carga', t.oid, 'references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s', t.relname, 'jnf_carga');
    end if;
  end loop;

  -- As cinco tabelas existem (a verificação não passa em silêncio por tabela ausente).
  if (select count(*) from pg_class cl
       where cl.relnamespace = 'acervo'::regnamespace and cl.relkind = 'r'
         and cl.relname in ('mapa_lema', 'mapa_versiculo_lema', 'mapa_fala', 'mapa_dicionario', 'mapa_grego_ausente')) <> 5 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: tabela do grego ausente, nada foi verificado';
  end if;
end
$$;
