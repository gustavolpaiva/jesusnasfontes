-- 0055 — Propostas de fonte: a Proposta do Estudante, a decisão do Admin e a tarefa de ficha (plano 05-06; PROP-01, PROP-03, PROP-04).
-- Idempotente. Sem segredo. SEM criar esquema, SEM criar extensão, SEM criar função ou gatilho: a função de decisão é de outro plano
-- (0056) e o limite de pendentes, de outro (0057). Esta migração só cria as três tabelas, o isolamento delas e a prova de que o papel do
-- Assistente e o da carga não alcançam nenhuma.
--
-- O motivo que o Estudante escreve pode revelar crença: é dado PESSOAL e é texto NÃO CONFIÁVEL. Por isso a Proposta mora em `privado`, com a
-- forma do consentimento (0010) e do histórico do Assistente (0048): `estudante_id` com chave estrangeira em CASCATA para `auth."user"` (apagar
-- a conta apaga a Proposta; o exportar da conta lê o catálogo de `privado` e a inclui sem mudar código) e RLS ligada e FORÇADA. Nada aqui
-- escreve em `acervo`: aprovar uma Proposta NÃO cria Fonte nem ficha (PROP-04); o texto nunca chega ao Assistente (AD5-13).
--
--   privado.proposta_de_fonte             a Proposta: o Estudante grava e lê as suas; o Admin com segundo fator lê todas; ninguém atualiza nem apaga
--   admin.decisao_de_proposta_de_fonte    a decisão do Admin (aprovada ou recusada, com motivo); "pendente" é a AUSÊNCIA de linha; só a função da 0056 escreve
--   admin.tarefa_de_ficha                 o rascunho de ficha criado na aprovação (só autor, título e edição); só a função da 0056 escreve
--
-- Privilégio (o bootstrap dá DML por padrão ao `jnf_app` em tabela nova de `privado` e de `admin`; aqui se aperta e se prova):
--   jnf_app         Proposta: `select, insert`; decisão e tarefa: `select`; nunca `update`, `delete`, `truncate`, `references` nem `trigger`
--   jnf_carga       nada
--   jnf_assistente  nada (AD5-13)
--   public          nada
-- As tabelas de `admin` têm RLS ligada e NÃO forçada (como `admin.registro_verificacao`, 0020): a função da 0056 grava como dona.

-- ───────────────────────── a Proposta ─────────────────────────

create table if not exists privado.proposta_de_fonte (
  id uuid not null default gen_random_uuid(),
  estudante_id uuid not null,
  criada_em timestamptz not null default now(),
  autor text not null,
  titulo text not null,
  edicao text not null,
  motivo text not null,
  endereco text null,
  origem text not null default 'formulario',
  -- A mesma obra do mesmo Estudante: minúsculas e espaços repetidos viram um, em CADA campo. As duas expressões ficam em colunas
  -- separadas e a unicidade é sobre as duas: juntar autor e título por um delimitador faria obras distintas colidirem ("A|B" + "C" e "A" + "B|C").
  -- O espaço que importa é o do Unicode (`[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]`: o `\s` do banco depende da localidade e deixaria passar EM SPACE e afins,
  -- 05-33a banco r3): a chave colapsa todos eles em um e só então apara, e os tamanhos medem o texto aparado do mesmo jeito.
  -- A aplicação já grava o texto em NFC, com espaço colapsado e aparado (`campos.ts`), mas o banco não confia nela (05-33a, banco r2): a chave
  -- também aplica NFC, então "José" e "Jose" + U+0301 são a MESMA obra mesmo numa inserção direta. O que o JavaScript trata como espaço além
  -- do ASCII (NBSP e afins) já chega normalizado.
  autor_normalizado text generated always as (lower(btrim(regexp_replace(normalize(autor, nfc), '[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+', ' ', 'g')))) stored,
  titulo_normalizado text generated always as (lower(btrim(regexp_replace(normalize(titulo, nfc), '[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+', ' ', 'g')))) stored,
  constraint proposta_de_fonte_pk primary key (id),
  constraint proposta_de_fonte_estudante_fk foreign key (estudante_id) references auth."user" (id) on delete cascade,
  -- Tetos em pontos de código (os mesmos de `LIMITES` em `campos.ts`).
  constraint proposta_de_fonte_autor_tamanho check (char_length(regexp_replace(autor, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g')) between 1 and 200),
  constraint proposta_de_fonte_titulo_tamanho check (char_length(regexp_replace(titulo, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g')) between 1 and 300),
  constraint proposta_de_fonte_edicao_tamanho check (char_length(regexp_replace(edicao, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g')) between 1 and 200),
  constraint proposta_de_fonte_motivo_tamanho check (char_length(regexp_replace(motivo, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g')) between 1 and 1500),
  -- Endereço: opcional, só sintaxe; http ou https com host, sem espaço e sem credencial embutida (nenhum `@` antes do fim da autoridade).
  constraint proposta_de_fonte_endereco_forma check (
    endereco is null or (
      char_length(endereco) between 1 and 300
      and endereco ~* '^https?://[^/?#\\[:space:]]'
      and endereco !~ '[[:space:]]'
      and endereco ~* '^https?://[^/?#@]*([/?#]|$)'
    )
  ),
  constraint proposta_de_fonte_origem_valida check (origem in ('formulario', 'assistente')),
  -- Defesa em profundidade: o banco não confia na aplicação. Controles, largura zero e marcas direcionais, separadores de linha e de
  -- parágrafo, bidirecionais, BOM, marcas de etiqueta e as classes Cf, Zl e Zp e a propriedade Default_Ignorable_Code_Point (lista gerada do Unicode do Node; inclui os seletores de variação
  -- U+FE00 a U+FE0F e U+E0100 a U+E01EF; 05-33a, módulo r1), como `campos.ts`. Só o motivo aceita quebra de linha (U+000A).
  constraint proposta_de_fonte_autor_caractere check (
    autor !~ '[\x01-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]'),
  constraint proposta_de_fonte_titulo_caractere check (
    titulo !~ '[\x01-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]'),
  constraint proposta_de_fonte_edicao_caractere check (
    edicao !~ '[\x01-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]'),
  constraint proposta_de_fonte_endereco_caractere check (
    endereco is null or endereco !~ '[\x01-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]'),
  constraint proposta_de_fonte_motivo_caractere check (
    motivo !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]'),
  constraint proposta_de_fonte_duplicada unique (estudante_id, autor_normalizado, titulo_normalizado)
);

-- As do Estudante, a mais recente primeiro (é também o índice da chave estrangeira); e a fila do Admin por data.
create index if not exists proposta_de_fonte_estudante_idx
  on privado.proposta_de_fonte (estudante_id, criada_em desc);
create index if not exists proposta_de_fonte_fila_idx
  on privado.proposta_de_fonte (criada_em, id);

-- ───────────────────────── a decisão do Admin ─────────────────────────

create table if not exists admin.decisao_de_proposta_de_fonte (
  proposta_id uuid not null,
  decisao text not null,
  motivo text not null,
  decidida_em timestamptz not null default now(),
  por uuid null,
  constraint decisao_de_proposta_de_fonte_pk primary key (proposta_id),
  constraint decisao_de_proposta_de_fonte_proposta_fk foreign key (proposta_id)
    references privado.proposta_de_fonte (id) on delete cascade,
  -- Apagar a conta do Admin não apaga a decisão: `por` fica nulo (como em `admin.registro_verificacao`).
  constraint decisao_de_proposta_de_fonte_por_fk foreign key (por) references auth."user" (id) on delete set null,
  constraint decisao_de_proposta_de_fonte_valida check (decisao in ('aprovada', 'recusada')),
  constraint decisao_de_proposta_de_fonte_motivo_tamanho check (char_length(normalize(regexp_replace(motivo, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g'), nfc)) between 3 and 1000),
  -- O mesmo bloqueio de invisiveis do motivo da Proposta (so o motivo aceita quebra de linha): tres U+200B nao sao justificativa (05-33a banco r4).
  constraint decisao_de_proposta_de_fonte_motivo_caractere check (motivo !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]')
);

-- ───────────────────────── a tarefa de ficha ─────────────────────────

create table if not exists admin.tarefa_de_ficha (
  id uuid not null default gen_random_uuid(),
  proposta_id uuid null,
  autor text not null,
  titulo text not null,
  edicao text not null,
  -- A Fase 5 só cria rascunho; escrever a ficha é o fluxo da Fase 2.
  estado text not null default 'rascunho',
  criada_em timestamptz not null default now(),
  constraint tarefa_de_ficha_pk primary key (id),
  -- Apagar a conta do Estudante apaga a Proposta e mantém a tarefa, sem o vínculo.
  constraint tarefa_de_ficha_proposta_fk foreign key (proposta_id)
    references privado.proposta_de_fonte (id) on delete set null,
  constraint tarefa_de_ficha_proposta_unica unique (proposta_id),
  constraint tarefa_de_ficha_autor_tamanho check (char_length(regexp_replace(autor, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g')) between 1 and 200),
  constraint tarefa_de_ficha_titulo_tamanho check (char_length(regexp_replace(titulo, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g')) between 1 and 300),
  constraint tarefa_de_ficha_edicao_tamanho check (char_length(regexp_replace(edicao, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g')) between 1 and 200),
  constraint tarefa_de_ficha_estado_unico check (estado = 'rascunho')
);

-- ───────────────────────── RLS e políticas ─────────────────────────

alter table privado.proposta_de_fonte enable row level security;
alter table privado.proposta_de_fonte force row level security;

-- O Estudante lê e grava só as suas; não há política de `update` nem de `delete` (e nenhum privilégio): uma Proposta enviada não se edita nem se apaga.
drop policy if exists dono_ve on privado.proposta_de_fonte;
create policy dono_ve on privado.proposta_de_fonte for select
  using (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid);

drop policy if exists dono_envia on privado.proposta_de_fonte;
create policy dono_envia on privado.proposta_de_fonte for insert
  with check (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid);

-- O Admin com segundo fator lê TODAS (molde da 0020): sem segundo fator, de Estudante, de geração antiga ou vencida, a função devolve nulo.
drop policy if exists admin_le on privado.proposta_de_fonte;
create policy admin_le on privado.proposta_de_fonte for select
  using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null);

alter table admin.decisao_de_proposta_de_fonte enable row level security;
alter table admin.tarefa_de_ficha enable row level security;

drop policy if exists so_admin on admin.decisao_de_proposta_de_fonte;
create policy so_admin on admin.decisao_de_proposta_de_fonte for select to jnf_app
  using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null);

-- O Estudante vê a decisão da PRÓPRIA Proposta: a subconsulta roda sob a RLS de quem lê, então só enxerga as que são dele.
drop policy if exists dono_ve on admin.decisao_de_proposta_de_fonte;
create policy dono_ve on admin.decisao_de_proposta_de_fonte for select to jnf_app
  using (exists (
    select 1 from privado.proposta_de_fonte p
     where p.id = decisao_de_proposta_de_fonte.proposta_id));

drop policy if exists so_admin on admin.tarefa_de_ficha;
create policy so_admin on admin.tarefa_de_ficha for select to jnf_app
  using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null);

-- ───────────────────────── privilégios (revoga o padrão do bootstrap) ─────────────────────────

revoke all on privado.proposta_de_fonte, admin.decisao_de_proposta_de_fonte, admin.tarefa_de_ficha from public;
revoke all on privado.proposta_de_fonte, admin.decisao_de_proposta_de_fonte, admin.tarefa_de_ficha
  from jnf_app, jnf_carga, jnf_assistente;

grant select, insert on privado.proposta_de_fonte to jnf_app;
grant select on admin.decisao_de_proposta_de_fonte to jnf_app;
grant select on admin.tarefa_de_ficha to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se algo ficou fora do previsto acima:
--   - as três tabelas existem, com a RLS no estado esperado e a dona fora dos papéis da aplicação;
--   - as políticas esperadas existem, com o comando certo, e as do Admin chamam `exigir_admin_mfa`;
--   - o aplicativo tem exatamente o que a matriz diz (nem em coluna, nem com repasse) e o PUBLIC não tem nada;
--   - o Assistente e a carga não têm privilégio nenhum, nem em coluna;
--   - a chave estrangeira de `estudante_id` é em cascata, e a da decisão também; a da tarefa é `set null`;
--   - toda tabela de `privado` tem `estudante_id` (sem ele o exportar da conta a omitiria ou falharia).
do $$
declare
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  com_opcao text := 'select with grant option,insert with grant option,update with grant option,delete with grant option,'
    || 'truncate with grant option,references with grant option,trigger with grant option'
    || case when current_setting('server_version_num')::integer >= 170000 then ',maintain with grant option' else '' end;
  alvo record;
  pol record;
  esperada record;
  papel text;
  a record;
  t record;
  n integer;
  tipo "char";
begin
  for alvo in
    select * from (values
      ('privado', 'proposta_de_fonte', true, true),
      ('admin', 'decisao_de_proposta_de_fonte', true, false),
      ('admin', 'tarefa_de_ficha', true, false)
    ) as v (esquema, nome, rls, forcada)
  loop
    select c.oid, c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole::text as dono
      into t
      from pg_class c
     where c.relnamespace = alvo.esquema::regnamespace and c.relname = alvo.nome and c.relkind = 'r';
    if not found then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s nao existe', alvo.esquema, alvo.nome);
    end if;
    if not t.relrowsecurity then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s sem RLS ligada', alvo.esquema, alvo.nome);
    end if;
    if alvo.forcada and not t.relforcerowsecurity then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s sem RLS forcada', alvo.esquema, alvo.nome);
    end if;
    if t.dono in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s com dono %s (papel da aplicacao)', alvo.esquema, alvo.nome, t.dono);
    end if;

    -- O PUBLIC não tem nada.
    for a in
      select x.privilege_type from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
       where c.oid = t.oid and x.grantee = 0
    loop
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s, o publico (PUBLIC) tem privilegio', alvo.esquema, alvo.nome);
    end loop;

    -- O Assistente e a carga: nada, nem em coluna.
    foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
      if has_table_privilege(papel, t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
         or has_any_column_privilege(papel, t.oid, 'select,insert,update,references') then
        raise exception using errcode = '42501',
          message = format('privilegio fora da matriz: objeto %s.%s, papel %s', alvo.esquema, alvo.nome, papel);
      end if;
    end loop;

    -- O aplicativo: leitura em todas; `insert` só na Proposta; nunca `update`, `delete`, `truncate`, `references`, `trigger`, nem repasse.
    if not has_table_privilege('jnf_app', t.oid, 'select') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s, papel jnf_app sem select', alvo.esquema, alvo.nome);
    end if;
    if has_table_privilege('jnf_app', t.oid, 'update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege('jnf_app', t.oid, 'update,references')
       or has_table_privilege('jnf_app', t.oid, com_opcao) then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s, papel jnf_app com escrita alem do previsto', alvo.esquema, alvo.nome);
    end if;
    if (alvo.nome = 'proposta_de_fonte') is distinct from has_table_privilege('jnf_app', t.oid, 'insert') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s, papel jnf_app com insert fora da matriz', alvo.esquema, alvo.nome);
    end if;
    if alvo.nome <> 'proposta_de_fonte' and has_any_column_privilege('jnf_app', t.oid, 'insert') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s.%s, papel jnf_app com insert em coluna', alvo.esquema, alvo.nome);
    end if;
  end loop;

  -- Políticas: exatamente as esperadas, cada uma com o comando certo (r = select, a = insert).
  for esperada in
    select * from (values
      ('privado.proposta_de_fonte', 'dono_ve', 'r', false),
      ('privado.proposta_de_fonte', 'dono_envia', 'a', false),
      ('privado.proposta_de_fonte', 'admin_le', 'r', true),
      ('admin.decisao_de_proposta_de_fonte', 'so_admin', 'r', true),
      ('admin.decisao_de_proposta_de_fonte', 'dono_ve', 'r', false),
      ('admin.tarefa_de_ficha', 'so_admin', 'r', true)
    ) as v (tabela, nome, comando, exige_mfa)
  loop
    select p.polcmd, pg_get_expr(p.polqual, p.polrelid) as usando
      into pol
      from pg_policy p
     where p.polrelid = esperada.tabela::regclass and p.polname = esperada.nome;
    if not found then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s sem a politica %s', esperada.tabela, esperada.nome);
    end if;
    if pol.polcmd is distinct from esperada.comando::"char" then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, politica %s com o comando errado', esperada.tabela, esperada.nome);
    end if;
    if esperada.exige_mfa and coalesce(pol.usando, '') not like '%exigir_admin_mfa%' then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, politica %s sem exigir_admin_mfa', esperada.tabela, esperada.nome);
    end if;
  end loop;
  select count(*) into n
    from pg_policy p
   where p.polrelid in ('privado.proposta_de_fonte'::regclass, 'admin.decisao_de_proposta_de_fonte'::regclass, 'admin.tarefa_de_ficha'::regclass);
  if n <> 6 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: as tres tabelas de Proposta tem politica a mais ou a menos';
  end if;

  -- Chaves estrangeiras: `estudante_id` e a da decisão em cascata; a da tarefa `set null`.
  for esperada in
    select * from (values
      ('privado.proposta_de_fonte', 'estudante_id', 'auth."user"', 'c'),
      ('admin.decisao_de_proposta_de_fonte', 'proposta_id', 'privado.proposta_de_fonte', 'c'),
      ('admin.tarefa_de_ficha', 'proposta_id', 'privado.proposta_de_fonte', 'n')
    ) as v (tabela, coluna, alvo, acao)
  loop
    select k.confdeltype into tipo
      from pg_constraint k
      join pg_attribute at on at.attrelid = k.conrelid and at.attnum = any (k.conkey)
     where k.contype = 'f' and k.conrelid = esperada.tabela::regclass
       and k.confrelid = esperada.alvo::regclass and at.attname = esperada.coluna;
    if tipo is distinct from esperada.acao::"char" then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto %s, chave estrangeira de %s sem a acao de apagar esperada', esperada.tabela, esperada.coluna);
    end if;
  end loop;

  -- Toda tabela de `privado` tem `estudante_id`: o exportar da conta lê o catálogo e falha (ou omitiria) sem ele.
  for t in
    select c.relname
      from pg_class c
     where c.relnamespace = 'privado'::regnamespace and c.relkind in ('r', 'p')
       and not exists (
         select 1 from pg_attribute at
          where at.attrelid = c.oid and at.attname = 'estudante_id' and at.attnum > 0 and not at.attisdropped)
     order by c.relname
  loop
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: tabela privado.%s sem estudante_id (o exportar da conta nao a cobriria)', t.relname);
  end loop;
end
$$;
