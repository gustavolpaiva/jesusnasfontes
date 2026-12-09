-- 0058 — Retorno do Estudante: a tabela, o isolamento e a prova de que o Assistente e a carga não a alcançam (plano 06-04; RET-01, RET-02, RET-04, RET-06, RET-08; AD6-01, AD6-02, AD6-05, AD6-08, AD6-33).
-- Idempotente. Sem segredo. SEM criar esquema, SEM criar extensão, SEM criar função ou gatilho: a decisão do Admin é de outra migração (0059) e o
-- limite de pendentes, de outra (0060). Esta só cria a tabela, o isolamento dela e a autoverificação.
--
-- O texto do retorno (sobre "ficha" ou "passagem") pode revelar crença: é dado PESSOAL e texto NÃO CONFIÁVEL. Por isso mora em `privado`, na forma da
-- Proposta (0055): `estudante_id` com chave estrangeira em CASCATA para `auth."user"` (apagar a conta apaga o retorno; o exportar da conta lê o catálogo de
-- `privado` e o inclui sem mudar código) e RLS ligada e FORÇADA. O texto nunca chega ao Assistente.
--
--   privado.retorno   o Estudante grava e lê os seus; o Admin com segundo fator lê todos (`admin_le`); ninguém atualiza nem apaga
--
-- Privilégio (o bootstrap dá DML por padrão ao `jnf_app` em tabela nova de `privado`; aqui se aperta e se prova):
--   jnf_app         `select, insert`; nunca `update`, `delete`, `truncate`, `references` nem `trigger`
--   jnf_carga       nada
--   jnf_assistente  nada
--
-- Os tetos e as listas repetem `src/modules/retornos/campos.ts` (o banco não confia na aplicação, RET-02).

create table if not exists privado.retorno (
  id uuid not null default gen_random_uuid(),
  estudante_id uuid not null,
  criado_em timestamptz not null default now(),
  tipo text not null,
  alvo text not null,
  texto text not null,
  referencia text null,
  origem text not null default 'formulario',
  -- O mesmo retorno do mesmo Estudante sobre o mesmo alvo (AD6-05): NFC, espaço do Unicode colapsado em um, aparado e minúsculo, como a Proposta (0055), e o
  -- resultado vira `md5` (AD6-33: a unicidade não indexa o texto inteiro). `md5` é imutável, então a coluna gerada é aceita.
  chave_de_duplicata text generated always as (md5(lower(btrim(regexp_replace(normalize(texto, nfc), '[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+', ' ', 'g'))))) stored,
  constraint retorno_pk primary key (id),
  constraint retorno_estudante_fk foreign key (estudante_id) references auth."user" (id) on delete cascade,
  constraint retorno_tipo_valido check (tipo in ('ajuste', 'correcao', 'melhoria')),
  constraint retorno_alvo_valido check (alvo in ('site', 'passagem', 'ficha', 'mapa')),
  constraint retorno_origem_valida check (origem in ('formulario')),
  -- Tetos em pontos de código, sobre o texto aparado e em NFC (06-47: U+0344 dobra na NFC) (os mesmos de `LIMITES` em `campos.ts`).
  constraint retorno_texto_tamanho check (char_length(normalize(regexp_replace(texto, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g'), nfc)) between 1 and 1500),
  constraint retorno_referencia_tamanho check (referencia is null or char_length(normalize(regexp_replace(referencia, '^[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+|[\s\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]+$', '', 'g'), nfc)) between 1 and 200),
  -- Defesa em profundidade: a MESMA classe de invisíveis da Proposta (0055). Só o texto aceita quebra de linha (U+000A); a referência é de uma linha só.
  constraint retorno_texto_caractere check (
    texto !~ '[\x01-\x09\x0b-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]'),
  constraint retorno_referencia_caractere check (
    referencia is null or referencia !~ '[\x01-\x1f\x7f-\x9f\u00ad\u034f\u0600-\u0605\u061c\u06dd\u070f\u0890-\u0891\u08e2\u115f-\u1160\u17b4-\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U000110bd\U000110cd\U00013430-\U0001343f\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]'),
  constraint retorno_duplicado unique (estudante_id, tipo, alvo, chave_de_duplicata)
);

-- Os do Estudante, o mais recente primeiro (é também o índice da chave estrangeira); e a fila do Admin por data.
create index if not exists retorno_estudante_idx
  on privado.retorno (estudante_id, criado_em desc);
create index if not exists retorno_fila_idx
  on privado.retorno (criado_em, id);

-- ───────────────────────── RLS e políticas ─────────────────────────

alter table privado.retorno enable row level security;
alter table privado.retorno force row level security;

-- O Estudante lê e grava só os seus; não há política de `update` nem de `delete` (e nenhum privilégio): um retorno enviado não se edita nem se apaga.
drop policy if exists dono_ve on privado.retorno;
create policy dono_ve on privado.retorno for select
  using (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid);

drop policy if exists dono_envia on privado.retorno;
create policy dono_envia on privado.retorno for insert
  with check (estudante_id = nullif(current_setting('app.estudante_id', true), '')::uuid);

-- O Admin com segundo fator lê TODOS (molde da 0020 e da 0055): sem segundo fator, de Estudante, de geração antiga ou vencida, a função devolve nulo.
drop policy if exists admin_le on privado.retorno;
create policy admin_le on privado.retorno for select
  using ((select acervo.exigir_admin_mfa(nullif(current_setting('app.sessao_admin', true), '')::uuid)) is not null);

-- ───────────────────────── privilégios (revoga o padrão do bootstrap) ─────────────────────────

revoke all on privado.retorno from public;
revoke all on privado.retorno from jnf_app, jnf_carga, jnf_assistente;

grant select, insert on privado.retorno to jnf_app;

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto (42501), com objeto e papel na mensagem e nunca valor nenhum, se algo ficou fora do previsto acima:
--   - a tabela existe, com a RLS ligada e forçada e a dona fora dos papéis da aplicação;
--   - as três políticas existem, com o comando certo, e a do Admin chama `exigir_admin_mfa`;
--   - o aplicativo tem exatamente `select` e `insert` (nem em coluna, nem com repasse) e o PUBLIC não tem nada;
--   - o Assistente e a carga não têm privilégio nenhum, nem em coluna;
--   - a chave estrangeira de `estudante_id` é em cascata;
--   - toda tabela de `privado` tem `estudante_id` (sem ele o exportar da conta a omitiria ou falharia).
do $$
declare
  manutencao text := case when current_setting('server_version_num')::integer >= 170000 then ',maintain' else '' end;
  com_opcao text := 'select with grant option,insert with grant option,update with grant option,delete with grant option,'
    || 'truncate with grant option,references with grant option,trigger with grant option'
    || case when current_setting('server_version_num')::integer >= 170000 then ',maintain with grant option' else '' end;
  pol record;
  esperada record;
  papel text;
  a record;
  t record;
  n integer;
  tipo "char";
begin
  select c.oid, c.relrowsecurity, c.relforcerowsecurity, c.relowner::regrole::text as dono
    into t
    from pg_class c
   where c.relnamespace = 'privado'::regnamespace and c.relname = 'retorno' and c.relkind = 'r';
  if not found then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.retorno nao existe';
  end if;
  if not t.relrowsecurity then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.retorno sem RLS ligada';
  end if;
  if not t.relforcerowsecurity then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.retorno sem RLS forcada';
  end if;
  if t.dono in ('jnf_app', 'jnf_carga', 'jnf_assistente') then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: objeto privado.retorno com dono %s (papel da aplicacao)', t.dono);
  end if;

  -- O PUBLIC não tem nada.
  for a in
    select x.privilege_type from pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) x
     where c.oid = t.oid and x.grantee = 0
  loop
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.retorno, o publico (PUBLIC) tem privilegio';
  end loop;

  -- O Assistente e a carga: nada, nem em coluna.
  foreach papel in array array['jnf_assistente', 'jnf_carga'] loop
    if has_table_privilege(papel, t.oid, 'select,insert,update,delete,truncate,references,trigger' || manutencao)
       or has_any_column_privilege(papel, t.oid, 'select,insert,update,references') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.retorno, papel %s', papel);
    end if;
  end loop;

  -- O aplicativo: `select` e `insert`; nunca `update`, `delete`, `truncate`, `references`, `trigger`, nem repasse.
  if not has_table_privilege('jnf_app', t.oid, 'select,insert') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.retorno, papel jnf_app sem select e insert';
  end if;
  if has_table_privilege('jnf_app', t.oid, 'update,delete,truncate,references,trigger' || manutencao)
     or has_any_column_privilege('jnf_app', t.oid, 'update,references')
     or has_table_privilege('jnf_app', t.oid, com_opcao) then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.retorno, papel jnf_app com escrita alem do previsto';
  end if;

  -- Políticas: exatamente as três esperadas, cada uma com o comando certo (r = select, a = insert).
  for esperada in
    select * from (values
      ('dono_ve', 'r', false),
      ('dono_envia', 'a', false),
      ('admin_le', 'r', true)
    ) as v (nome, comando, exige_mfa)
  loop
    select p.polcmd, pg_get_expr(p.polqual, p.polrelid) as usando
      into pol
      from pg_policy p
     where p.polrelid = 'privado.retorno'::regclass and p.polname = esperada.nome;
    if not found then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.retorno sem a politica %s', esperada.nome);
    end if;
    if pol.polcmd is distinct from esperada.comando::"char" then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.retorno, politica %s com o comando errado', esperada.nome);
    end if;
    if esperada.exige_mfa and coalesce(pol.usando, '') not like '%exigir_admin_mfa%' then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: objeto privado.retorno, politica %s sem exigir_admin_mfa', esperada.nome);
    end if;
  end loop;
  select count(*) into n from pg_policy p where p.polrelid = 'privado.retorno'::regclass;
  if n <> 3 then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.retorno com politica a mais ou a menos';
  end if;

  -- Chave estrangeira de `estudante_id`: em cascata (apagar a conta apaga o retorno).
  select k.confdeltype into tipo
    from pg_constraint k
    join pg_attribute at on at.attrelid = k.conrelid and at.attnum = any (k.conkey)
   where k.contype = 'f' and k.conrelid = 'privado.retorno'::regclass
     and k.confrelid = 'auth."user"'::regclass and at.attname = 'estudante_id';
  if tipo is distinct from 'c'::"char" then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: objeto privado.retorno, chave estrangeira de estudante_id sem a acao de apagar esperada';
  end if;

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
