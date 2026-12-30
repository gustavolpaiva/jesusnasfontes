-- 0067 — O Tema editorial e as notas de palavra e de variante (Fase 7).
-- Idempotente. Sem segredo. SEM criar esquema e SEM criar extensão.
--
--   conteudo.tema            a página pública do Tema (mesmo id do Mapa, sem chave estrangeira para ele)
--   conteudo.tema_estudo     os Estudos do Tema, em ordem
--   conteudo.tema_termo      o glossário do Tema
--   conteudo.nota            nota de palavra ou de variante de manuscrito, presa a um intervalo de versículos
--   conteudo.nota_citacao    a Citação da nota: um alvo por linha (item de ficha, parágrafo de Fonte ou Passagem)
--
-- Sem política de linha, de propósito: as cinco tabelas guardam só o que já é público no repositório (sem rascunho, sem estado privado).
-- A regra "sem Fonte visível, a nota não aparece" vem da política de linha das tabelas do acervo que a leitura atravessa como `jnf_app`.
-- `on delete cascade` em ficha_item_id e fonte_paragrafo_id é de propósito: a carga de fichas apaga o item que saiu da ficha, e uma nota
-- que o citasse travaria o build por chave estrangeira. Com o cascade a Citação some e a nota some da tela.
-- Privilégio: `jnf_app` só lê; `jnf_carga` tem DML sem truncate, references e trigger; `jnf_assistente` não tem nada (nem uso do esquema).

create table if not exists conteudo.tema (
  id text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  nome text not null check (length(btrim(nome)) > 0),
  resumo text not null check (length(btrim(resumo)) > 0),
  revisao integer not null check (revisao > 0),
  atualizado_em timestamptz not null default now()
);

create table if not exists conteudo.tema_estudo (
  tema_id text not null references conteudo.tema (id) on delete cascade,
  ordem smallint not null check (ordem > 0),
  estudo_id uuid not null references conteudo.estudo (id) on delete restrict,
  primary key (tema_id, ordem),
  unique (tema_id, estudo_id)
);

create table if not exists conteudo.tema_termo (
  tema_id text not null references conteudo.tema (id) on delete cascade,
  ordem smallint not null check (ordem > 0),
  termo text not null check (length(btrim(termo)) > 0),
  definicao text not null check (char_length(definicao) between 1 and 600),
  primary key (tema_id, ordem)
);

create table if not exists conteudo.nota (
  id text primary key check (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  tema_id text not null references conteudo.tema (id) on delete cascade,
  tipo text not null check (tipo in ('palavra', 'variante')),
  versiculo_inicio integer not null references acervo.versiculo (id),
  versiculo_fim integer not null references acervo.versiculo (id),
  ordem smallint not null check (ordem > 0),
  titulo text not null check (char_length(titulo) between 1 and 120),
  resumo text not null check (char_length(resumo) between 1 and 240),
  texto text not null check (char_length(texto) between 1 and 1200),
  termo text null,
  transliteracao text null check (transliteracao is null or transliteracao ~ '^[a-z]+(-[a-z]+)*$'),
  eco_lingua text null check (eco_lingua is null or eco_lingua in ('he', 'arc')),
  eco_transliteracao text null,
  eco_glosa text null,
  testemunhos jsonb not null default '[]'::jsonb,
  grau text not null check (grau in ('consenso', 'posicao-majoritaria', 'disputada')),
  proposta_fornecedor text not null,
  proposta_modelo text not null,
  conferida_fornecedor text not null,
  conferida_modelo text not null,
  conferida_em date not null,
  conteudo_hash text not null check (conteudo_hash ~ '^[0-9a-f]{64}$'),
  constraint nota_ordem_unica unique (tema_id, ordem),
  constraint nota_versiculos_em_ordem check (versiculo_inicio <= versiculo_fim),
  constraint nota_termo_nfc check (termo is null or termo = normalize(termo, nfc)),
  constraint nota_tipo_e_termo check ((tipo = 'palavra') = (termo is not null and transliteracao is not null)),
  constraint nota_variante_com_testemunho check (tipo <> 'variante' or jsonb_array_length(testemunhos) >= 1),
  constraint nota_eco_completo check (num_nonnulls(eco_lingua, eco_transliteracao, eco_glosa) in (0, 3)),
  constraint nota_conferente_de_outro_fornecedor check (proposta_fornecedor <> conferida_fornecedor)
);
create index if not exists nota_por_versiculo on conteudo.nota (versiculo_inicio, versiculo_fim);

create table if not exists conteudo.nota_citacao (
  nota_id text not null references conteudo.nota (id) on delete cascade,
  ordem smallint not null check (ordem > 0),
  ficha_item_id text null references acervo.ficha_item (id) on delete cascade,
  fonte_paragrafo_id text null references acervo.fonte_paragrafo (id) on delete cascade,
  versiculo_inicio integer null references acervo.versiculo (id),
  versiculo_fim integer null references acervo.versiculo (id),
  texto_id text null check (texto_id is null or texto_id in ('blivre-n4', 'blivre-tr')),
  trecho text null check (trecho is null or char_length(trecho) between 1 and 600),
  idioma text null check (idioma is null or idioma in ('pt', 'en', 'grc')),
  primary key (nota_id, ordem),
  constraint nota_citacao_um_alvo check (num_nonnulls(ficha_item_id, fonte_paragrafo_id, versiculo_inicio) = 1),
  constraint nota_citacao_passagem_inteira check ((versiculo_inicio is null) = (versiculo_fim is null)),
  constraint nota_citacao_passagem_em_ordem check (versiculo_inicio is null or versiculo_fim >= versiculo_inicio),
  constraint nota_citacao_texto_so_na_passagem check (texto_id is null or versiculo_inicio is not null),
  constraint nota_citacao_trecho_com_idioma check (trecho is null or idioma is not null),
  constraint nota_citacao_trecho_de_ficha_curto check (ficha_item_id is null or trecho is null or char_length(trecho) <= 300)
);

-- ───────────────────────── concessões ─────────────────────────

revoke all on conteudo.tema, conteudo.tema_estudo, conteudo.tema_termo, conteudo.nota, conteudo.nota_citacao from public;
revoke all on conteudo.tema, conteudo.tema_estudo, conteudo.tema_termo, conteudo.nota, conteudo.nota_citacao from jnf_assistente;
revoke truncate, references, trigger on conteudo.tema, conteudo.tema_estudo, conteudo.tema_termo, conteudo.nota, conteudo.nota_citacao
  from jnf_carga, jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com tabela e papel na mensagem e nunca valor nenhum, se algum privilégio ficou fora da matriz.
-- O privilégio MAINTAIN só existe do PostgreSQL 17 em diante.
do $$
declare
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  t record;
  r record;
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

  if has_schema_privilege('jnf_assistente', 'conteudo', 'usage') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: esquema conteudo, papel jnf_assistente';
  end if;

  for t in
    select cl.oid, cl.relname
      from pg_class cl
     where cl.relnamespace = 'conteudo'::regnamespace
       and cl.relkind in ('r', 'p')
       and cl.relname in ('tema', 'tema_estudo', 'tema_termo', 'nota', 'nota_citacao')
     order by cl.relname
  loop
    if has_table_privilege('jnf_assistente', t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_assistente', t.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s', t.relname, 'jnf_assistente');
    end if;

    if not has_table_privilege('jnf_app', t.oid, 'select')
       or has_table_privilege('jnf_app', t.oid, 'insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_app', t.oid, 'insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s', t.relname, 'jnf_app');
    end if;

    if not has_table_privilege('jnf_carga', t.oid, 'select')
       or not has_table_privilege('jnf_carga', t.oid, 'insert')
       or not has_table_privilege('jnf_carga', t.oid, 'update')
       or not has_table_privilege('jnf_carga', t.oid, 'delete')
       or has_table_privilege('jnf_carga', t.oid, 'truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_carga', t.oid, 'references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, papel %s', t.relname, 'jnf_carga');
    end if;

    if exists (select 1 from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
                where c.oid = t.oid and x.grantee = 0) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: tabela %s, o publico (PUBLIC) tem privilegio', t.relname);
    end if;
  end loop;

  if (select count(*) from pg_class cl
       where cl.relnamespace = 'conteudo'::regnamespace and cl.relkind in ('r', 'p')
         and cl.relname in ('tema', 'tema_estudo', 'tema_termo', 'nota', 'nota_citacao')) <> 5 then
    raise exception using errcode = '42501', message = 'privilegio fora da matriz: tabela do Tema ausente em conteudo';
  end if;
end
$$;
