-- 0039 — Acervo: os nós do Mapa (Pessoa, Lugar, evento, Tema, seção de Robertson) e o registro de carga (plano 03-02, D-17 e D-33, MAPA-05 e MAPA-11).
-- Idempotente. Sem segredo. Sem criar esquema: o esquema novo só nasceria pelo bootstrap do dono, então os nós moram em `acervo` (D-33).
--
-- O bootstrap dá, a TODA tabela nova do `acervo` criada por jnf_migra, `select` ao jnf_app, DML ao jnf_carga e `select` ao jnf_assistente
-- (scripts/db/bootstrap-papeis.ts:25-41). Para os nós do Mapa isso é demais: o Assistente não lê nada do Mapa antes do portão da Fase 4
-- (D-35), o aplicativo nunca lê a coordenada do Lugar (D-08) e o registro de carga é só da carga. O revoke abaixo é explícito, por tabela, e o
-- bloco do fim FALHA ALTO se algum privilégio ficou fora da matriz (a falha vira pendência do dono, nunca contorno).
--
-- Nenhuma coluna guarda data, ano, duração nem ordem cronológica (MAPA-11, D-08): a `ordem` do evento é a do TEXTO.

-- ───────────────────────── os nós ─────────────────────────

create table if not exists acervo.mapa_pessoa (
  id text primary key check (id ~ '^[a-z0-9_-]+$'),
  nome_en text not null,
  nome_pt text null,
  tem_forma_consagrada boolean not null default false,
  genero text null
);

-- A coordenada é guardada para a Fase 4 (e para o dono) e nunca lida pelo aplicativo: ver a concessão por coluna abaixo.
create table if not exists acervo.mapa_lugar (
  id text primary key check (id ~ '^[a-z0-9_-]+$'),
  nome_en text not null,
  nome_pt text null,
  tem_forma_consagrada boolean not null default false,
  latitude numeric null,
  longitude numeric null
);

create table if not exists acervo.mapa_evento (
  id text primary key check (id ~ '^[a-z0-9_-]+$'),
  titulo_en text not null,
  titulo_pt text null,
  ordem integer not null
);

create table if not exists acervo.mapa_evento_versiculo (
  evento_id text not null references acervo.mapa_evento (id) on delete cascade,
  versiculo_id integer not null references acervo.versiculo (id),
  primary key (evento_id, versiculo_id)
);

create index if not exists mapa_evento_versiculo_por_versiculo
  on acervo.mapa_evento_versiculo (versiculo_id);

create table if not exists acervo.mapa_tema (
  id text primary key check (id ~ '^[a-z0-9_-]+$'),
  nome_pt text not null,
  descricao_pt text null,
  grupo text null,
  ordem integer not null
);

-- A seção da Harmonia de Robertson: a ordem é a do livro, não a do tempo.
create table if not exists acervo.mapa_pericope (
  id text primary key check (id ~ '^[a-z0-9_-]+$'),
  ordem integer not null unique,
  titulo_en text not null,
  titulo_pt text null
);

-- O trecho de cada evangelho (40 a 43) que a seção cobre; `inicio` e `fim` são chaves de versículo BBCCCVVV do MESMO evangelho.
create table if not exists acervo.mapa_pericope_trecho (
  pericope_id text not null references acervo.mapa_pericope (id) on delete cascade,
  evangelho smallint not null check (evangelho between 40 and 43),
  inicio integer not null,
  fim integer not null,
  primary key (pericope_id, inicio),
  check (inicio <= fim),
  check (inicio / 1000000 = evangelho and fim / 1000000 = evangelho)
);

create index if not exists mapa_pericope_trecho_por_passagem
  on acervo.mapa_pericope_trecho (evangelho, inicio, fim);

-- O que a última carga de cada conjunto gravou: a geração e o selo do lock. Só a carga lê e escreve.
create table if not exists acervo.mapa_carga_registro (
  conjunto text primary key,
  geracao integer not null,
  sha256_lock text not null check (sha256_lock ~ '^[0-9a-f]{64}$'),
  carregado_em timestamptz not null default now()
);

-- ───────────────────────── concessões (D-33, D-35, D-08) ─────────────────────────

-- O Assistente não lê nada do Mapa antes do portão da Fase 4.
revoke all on acervo.mapa_pessoa from jnf_assistente;
revoke all on acervo.mapa_lugar from jnf_assistente;
revoke all on acervo.mapa_evento from jnf_assistente;
revoke all on acervo.mapa_evento_versiculo from jnf_assistente;
revoke all on acervo.mapa_tema from jnf_assistente;
revoke all on acervo.mapa_pericope from jnf_assistente;
revoke all on acervo.mapa_pericope_trecho from jnf_assistente;
revoke all on acervo.mapa_carga_registro from jnf_assistente;

-- O registro de carga não é do aplicativo: nem leitura.
revoke all on acervo.mapa_carga_registro from jnf_app;

-- O aplicativo lê o Lugar sem a coordenada: a leitura passa a ser por coluna.
revoke select on acervo.mapa_lugar from jnf_app;
grant select (id, nome_en, nome_pt, tem_forma_consagrada) on acervo.mapa_lugar to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Percorre TODA tabela `acervo.mapa_*` que existe quando a migração roda (inclusive as de planos futuros que a reapliquem: tabela nova
-- sem revoke reprova aqui) e falha alto, com tabela e papel na mensagem e nunca valor nenhum, se algum privilégio ficou fora da matriz.
-- Os privilégios contam também o que veio do papel PUBLIC. A guarda permanente é a matriz testada (tests/support/matriz-privilegios).
--   - o Assistente não tem NENHUM privilégio em tabela do Mapa, nem em coluna; o aplicativo só lê e nunca lê coordenada;
--   - o registro de carga não é legível pelo aplicativo; a carga tem DML e nunca TRUNCATE, REFERENCES, TRIGGER nem MAINTAIN;
--   - o privilégio MAINTAIN (LOCK TABLE, VACUUM, ANALYZE, REINDEX) só existe do PostgreSQL 17 em diante;
--   - nenhum dos três papéis da aplicação é membro de papel algum (`SET ROLE` ou herança, inclusive pg_read_all_data): o que o Assistente
--     não lê, ele não alcança por papel.
do $$
declare
  t record;
  c record;
  r record;
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
begin
  -- Papéis alcançáveis: quem é membro de outro papel (mesmo sem herdar, basta `SET ROLE`) ganha os privilégios dele, inclusive os dos
  -- papéis predefinidos (pg_read_all_data, pg_write_all_data). Os três papéis da aplicação não são membros de papel nenhum.
  for r in
    select m.member::regrole::text as de, m.roleid::regrole::text as para
      from pg_auth_members m
     where m.member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)
     order by 1, 2
  loop
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e membro do papel %s', r.de, r.para);
  end loop;

  for t in
    select cl.oid, cl.relname
      from pg_class cl
     where cl.relnamespace = 'acervo'::regnamespace
       and cl.relkind in ('r', 'p')
       and cl.relname like 'mapa\_%'
     order by cl.relname
  loop
    -- O Assistente: nenhum privilégio, nem em coluna.
    if has_table_privilege('jnf_assistente', t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_assistente', t.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s', t.relname, 'jnf_assistente');
    end if;

    -- O aplicativo só lê: nenhuma escrita em nenhuma tabela do Mapa.
    if has_table_privilege('jnf_app', t.oid, 'insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_app', t.oid, 'insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s', t.relname, 'jnf_app');
    end if;

    -- O aplicativo nunca lê coordenada, em tabela nenhuma do Mapa.
    for c in
      select a.attnum
        from pg_attribute a
       where a.attrelid = t.oid and a.attnum > 0 and not a.attisdropped
         and a.attname in ('latitude', 'longitude')
    loop
      if has_column_privilege('jnf_app', t.oid, c.attnum, 'select') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: tabela %s, papel %s', t.relname, 'jnf_app');
      end if;
    end loop;

    -- O registro de carga não é legível pelo aplicativo.
    if t.relname = 'mapa_carga_registro'
       and (has_table_privilege('jnf_app', t.oid, 'select')
            or has_any_column_privilege('jnf_app', t.oid, 'select')) then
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
end
$$;
