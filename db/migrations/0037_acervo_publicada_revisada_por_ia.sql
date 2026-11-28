-- 0037 — Acervo: o estado "publicada como revisada por IA" para a ficha e para o Grau de certeza com a Citação (ACER-03,
-- ACER-06, ACER-07, ACER-10). Idempotente: pode ser aplicada de novo. Sem segredo algum neste arquivo. A 0036 já está
-- aplicada e não é editada.
--
-- O contrato que esta migração fixa:
--   1. O estado novo é DISTINTO de "verificada". Mora em tabelas próprias (`acervo.publicacao_ia_ficha` e
--      `acervo.publicacao_ia_afirmacao`) que ninguém da aplicação escreve: nem a carga, nem o aplicativo, nem o Assistente.
--      Só as funções `acervo.publicar_ficha_revisada_por_ia`, `acervo.publicar_grau_revisado_por_ia` e
--      `acervo.retirar_publicacao_ia_ficha` gravam, e só `jnf_carga` as executa.
--   2. Nenhum caminho daqui cria `verificacao_ficha`, `conferencia_item`, `aprovacao_afirmacao` nem registro de verificação.
--      A verificação humana continua possível (`acervo.verificar_ficha`, `acervo.aprovar_afirmacao`, que não mudam) e VENCE:
--      a tela mostra "Verificada em" quando há verificação válida, e o Grau aprovado por Admin vale no lugar do proposto
--      por IA.
--   3. "Publicada por IA" não é coluna: é existir linha cujo hash é o do conteúdo ATUAL (da ficha; do texto da Afirmação e
--      do conjunto de Citações) e, para o Grau, cujos alvos ainda sustentam a Citação. Mudou o conteúdo, mudou o hash, e a
--      marca deixa de valer sozinha, sem apagar nada. A marca guarda a `revisao` do arquivo versionado de onde veio: uma
--      marca nunca é substituída por outra de revisão menor (o build de uma versão anterior pula).
--   4. O Assistente não enxerga nada disto: as políticas novas são só `to jnf_app`.
--
-- Concorrência (lições dos planos 17 e 18): cada função trava a linha-pai (`for update`) e lê o hash na linha TRAVADA,
-- nunca no parâmetro; o hash gravado é o lido. A decisão lê outras linhas, então exige READ COMMITTED (`0A000`, ver 0019).
--
-- Códigos de erro (a carga os distingue sem ler texto do banco):
--   22023  Grau fora da lista fechada, ou revisão que não é inteiro positivo
--   40001  o conteúdo mudou desde a leitura (hash velho), ou a ficha/Afirmação não existe
--   P0002  a Afirmação não tem nenhuma Citação
--   P0003  alguma Citação aponta para alvo que não sustenta: ficha sem verificação nem marca válida, Fonte não publicada
--          ou trecho que saiu do parágrafo
--   0A000  transação fora de READ COMMITTED
-- Resultado das funções de publicação: 'marcada' (gravou), 'inalterada' (já estava assim) ou 'pulada' (a marca gravada é de
-- revisão maior e nada foi escrito).
--
-- Limite honesto (igual ao da 0017): quem controla a credencial de carga ainda publica conteúdo com hash coerente, e quem
-- controla `jnf_migra` pode desligar gatilho. Isto fecha o código de aplicação e o agente sem a credencial de carga.

-- ───────────────────────── as marcas (sem escrita para ninguém da aplicação) ─────────────────────────

create table if not exists acervo.publicacao_ia_ficha (
  ficha_id uuid primary key references acervo.ficha (fonte_id) on delete cascade,
  ficha_hash text not null check (ficha_hash ~ '^[0-9a-f]{64}$'),
  revisao integer not null check (revisao > 0),
  publicada_em timestamptz not null default now()
);

create table if not exists acervo.publicacao_ia_afirmacao (
  afirmacao_id text primary key references acervo.afirmacao (id) on delete cascade,
  texto_hash text not null check (texto_hash ~ '^[0-9a-f]{64}$'),
  grau text not null check (grau in ('consenso', 'posicao-majoritaria', 'disputada')),
  citacoes_hash text not null check (citacoes_hash ~ '^[0-9a-f]{64}$'),
  revisao integer not null check (revisao > 0),
  publicada_em timestamptz not null default now()
);

-- Logo depois de criar, antes de qualquer outra coisa (a lição da 0017): sem escrita para nenhum dos três papéis.
revoke insert, update, delete, truncate on acervo.publicacao_ia_ficha from jnf_carga, jnf_app, jnf_assistente;
revoke insert, update, delete, truncate on acervo.publicacao_ia_afirmacao from jnf_carga, jnf_app, jnf_assistente;

-- ───────────────────────── leitura: a marca vale? ─────────────────────────

-- A marca da ficha vale para o hash ATUAL dela. Lê sem depender da política de quem consulta (as políticas de `ficha`,
-- `fonte` e da própria marca a chamam: sem `security definer` haveria recursão de política).
create or replace function acervo.ficha_publicada_por_ia(p_ficha uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1
      from acervo.publicacao_ia_ficha p
      join acervo.ficha f on f.fonte_id = p.ficha_id
     where p.ficha_id = p_ficha and p.ficha_hash = f.conteudo_hash)
$$;

revoke all on function acervo.ficha_publicada_por_ia(uuid) from public;
revoke all on function acervo.ficha_publicada_por_ia(uuid) from jnf_carga, jnf_assistente;
grant execute on function acervo.ficha_publicada_por_ia(uuid) to jnf_app;

-- A regra de `citacoes_sustentadas` (0032) com UMA porta a mais: a ficha do item pode estar verificada para o hash atual OU
-- publicada por IA para o hash atual. O resto é igual (Fonte integral publicada, trecho ainda dentro do parágrafo).
create or replace function acervo.citacoes_sustentadas_ia(p_afirmacao text) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (select 1 from acervo.citacao c where c.afirmacao_id = p_afirmacao)
     and not exists (
       select 1
         from acervo.citacao c
        where c.afirmacao_id = p_afirmacao
          and (
            (c.ficha_item_id is not null and not exists (
               select 1
                 from acervo.ficha_item i
                 join acervo.ficha fi on fi.fonte_id = i.ficha_id
                where i.id = c.ficha_item_id
                  and (exists (select 1 from acervo.verificacao_ficha v
                                where v.ficha_id = fi.fonte_id and v.ficha_hash = fi.conteudo_hash)
                       or exists (select 1 from acervo.publicacao_ia_ficha p
                                   where p.ficha_id = fi.fonte_id and p.ficha_hash = fi.conteudo_hash))))
            or
            (c.fonte_paragrafo_id is not null and not exists (
               select 1
                 from acervo.fonte_paragrafo p
                 join acervo.fonte_secao s on s.id = p.secao_id
                 join acervo.fonte o on o.id = s.fonte_id
                where p.id = c.fonte_paragrafo_id and o.tipo_texto = 'integral' and o.publicada
                  and (c.trecho is null
                       or strpos(acervo.espaco_normalizado(p.texto), acervo.espaco_normalizado(c.trecho)) > 0)))
          ))
$$;

revoke all on function acervo.citacoes_sustentadas_ia(text) from public;
revoke all on function acervo.citacoes_sustentadas_ia(text) from jnf_carga, jnf_assistente;
grant execute on function acervo.citacoes_sustentadas_ia(text) to jnf_app;

-- A marca do Grau VALE: há linha, o texto e o conjunto de Citações são os da marca e os alvos sustentam.
create or replace function acervo.publicacao_ia_vale(p_afirmacao text) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1
      from acervo.publicacao_ia_afirmacao a
      join acervo.afirmacao f on f.id = a.afirmacao_id
     where a.afirmacao_id = p_afirmacao
       and a.texto_hash = f.texto_hash
       and a.citacoes_hash = acervo.hash_citacoes(f.id)
       and acervo.citacoes_sustentadas_ia(f.id))
$$;

revoke all on function acervo.publicacao_ia_vale(text) from public;
revoke all on function acervo.publicacao_ia_vale(text) from jnf_carga, jnf_assistente;
grant execute on function acervo.publicacao_ia_vale(text) to jnf_app;

-- ───────────────────────── as únicas portas que gravam a marca ─────────────────────────

create or replace function acervo.publicar_ficha_revisada_por_ia(p_ficha uuid, p_hash text, p_revisao integer)
returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_hash text;
  v_revisao integer;
  v_gravado text;
begin
  perform acervo.exigir_leitura_confirmada();
  if p_revisao is null or p_revisao <= 0 then
    raise exception 'revisão inválida' using errcode = '22023';
  end if;

  -- Trava a linha da ficha ANTES de ler o hash que vira marca: toda mudança de conteúdo escreve esta linha (gatilhos da
  -- 0018), então ela não muda sob esta transação; se estava mudando, a leitura espera o commit e devolve o hash novo.
  select f.conteudo_hash into v_hash from acervo.ficha f where f.fonte_id = p_ficha for update;
  if v_hash is null or v_hash is distinct from p_hash then
    raise exception 'a ficha mudou desde a leitura' using errcode = '40001';
  end if;

  select p.ficha_hash, p.revisao into v_gravado, v_revisao
    from acervo.publicacao_ia_ficha p where p.ficha_id = p_ficha;
  if v_revisao is not null then
    if v_revisao > p_revisao then
      return 'pulada';
    end if;
    if v_revisao = p_revisao and v_gravado = v_hash then
      return 'inalterada';
    end if;
  end if;

  -- O hash gravado é o lido do banco com a linha travada, nunca o parâmetro.
  insert into acervo.publicacao_ia_ficha (ficha_id, ficha_hash, revisao)
    values (p_ficha, v_hash, p_revisao)
    on conflict (ficha_id) do update
      set ficha_hash = excluded.ficha_hash, revisao = excluded.revisao, publicada_em = now();
  return 'marcada';
end
$$;

revoke all on function acervo.publicar_ficha_revisada_por_ia(uuid, text, integer) from public;
revoke all on function acervo.publicar_ficha_revisada_por_ia(uuid, text, integer) from jnf_app, jnf_assistente;
grant execute on function acervo.publicar_ficha_revisada_por_ia(uuid, text, integer) to jnf_carga;

create or replace function acervo.publicar_grau_revisado_por_ia(
  p_afirmacao text, p_texto_hash text, p_grau text, p_citacoes_hash text, p_revisao integer
) returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_texto_hash text;
  v_citacoes_hash text;
  v_revisao integer;
  v_grau text;
  v_hash_gravado text;
  v_citacoes_gravado text;
begin
  perform acervo.exigir_leitura_confirmada();
  if p_grau is null or p_grau not in ('consenso', 'posicao-majoritaria', 'disputada') then
    raise exception 'grau fora da lista' using errcode = '22023';
  end if;
  if p_revisao is null or p_revisao <= 0 then
    raise exception 'revisão inválida' using errcode = '22023';
  end if;

  -- Trava a Afirmação ANTES de ler os hashes (como `aprovar_afirmacao`, 0035).
  select a.texto_hash into v_texto_hash from acervo.afirmacao a where a.id = p_afirmacao for update;
  if v_texto_hash is null or v_texto_hash is distinct from p_texto_hash then
    raise exception 'a Afirmação mudou desde a leitura' using errcode = '40001';
  end if;

  -- Os alvos não mudam de estado sob esta decisão: trava (FOR SHARE) as Fontes de todos os alvos e, só depois, as fichas,
  -- sempre na ordem do endereço da Fonte (a ordem da carga e da aprovação humana, ver 0035).
  perform 1
    from acervo.fonte o
   where o.id in (
     select s.fonte_id
       from acervo.citacao c
       join acervo.fonte_paragrafo p on p.id = c.fonte_paragrafo_id
       join acervo.fonte_secao s on s.id = p.secao_id
      where c.afirmacao_id = p_afirmacao
     union
     select i.ficha_id
       from acervo.citacao c join acervo.ficha_item i on i.id = c.ficha_item_id
      where c.afirmacao_id = p_afirmacao)
   order by o.slug
     for share;
  perform 1
    from acervo.ficha fi
   where fi.fonte_id in (
     select i.ficha_id from acervo.citacao c join acervo.ficha_item i on i.id = c.ficha_item_id
      where c.afirmacao_id = p_afirmacao)
   order by fi.fonte_id
     for share;

  v_citacoes_hash := acervo.hash_citacoes(p_afirmacao);
  if v_citacoes_hash is distinct from p_citacoes_hash then
    raise exception 'o conjunto de Citações mudou desde a leitura' using errcode = '40001';
  end if;
  if not exists (select 1 from acervo.citacao c where c.afirmacao_id = p_afirmacao) then
    raise exception 'a Afirmação não tem Citação' using errcode = 'P0002';
  end if;
  if not acervo.citacoes_sustentadas_ia(p_afirmacao) then
    raise exception 'alguma Citação aponta para alvo que não sustenta (ficha sem verificação nem marca válida, Fonte não publicada ou trecho fora do parágrafo)'
      using errcode = 'P0003';
  end if;

  select p.revisao, p.grau, p.texto_hash, p.citacoes_hash
    into v_revisao, v_grau, v_hash_gravado, v_citacoes_gravado
    from acervo.publicacao_ia_afirmacao p where p.afirmacao_id = p_afirmacao;
  if v_revisao is not null then
    if v_revisao > p_revisao then
      return 'pulada';
    end if;
    if v_revisao = p_revisao and v_grau = p_grau and v_hash_gravado = v_texto_hash
       and v_citacoes_gravado = v_citacoes_hash then
      return 'inalterada';
    end if;
  end if;

  -- Os hashes gravados são os lidos do banco com a linha travada, nunca os parâmetros. A aprovação humana, se houver,
  -- NÃO é tocada: esta função nunca escreve em `aprovacao_afirmacao`.
  insert into acervo.publicacao_ia_afirmacao (afirmacao_id, texto_hash, grau, citacoes_hash, revisao)
    values (p_afirmacao, v_texto_hash, p_grau, v_citacoes_hash, p_revisao)
    on conflict (afirmacao_id) do update
      set texto_hash = excluded.texto_hash, grau = excluded.grau, citacoes_hash = excluded.citacoes_hash,
          revisao = excluded.revisao, publicada_em = now();
  return 'marcada';
end
$$;

revoke all on function acervo.publicar_grau_revisado_por_ia(text, text, text, text, integer) from public;
revoke all on function acervo.publicar_grau_revisado_por_ia(text, text, text, text, integer) from jnf_app, jnf_assistente;
grant execute on function acervo.publicar_grau_revisado_por_ia(text, text, text, text, integer) to jnf_carga;

-- Retirar a MARCA de uma ficha (nunca a ficha): é o que o `retiradas` do arquivo versionado manda fazer. O Grau que dependia
-- dela deixa de valer sozinho (a regra `citacoes_sustentadas_ia` não a encontra mais). Devolve quantas marcas apagou (0 ou 1).
create or replace function acervo.retirar_publicacao_ia_ficha(p_slug text) returns integer
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_id uuid;
  v_n integer;
begin
  perform acervo.exigir_leitura_confirmada();
  select f.fonte_id into v_id
    from acervo.ficha f join acervo.fonte o on o.id = f.fonte_id
   where o.slug = p_slug and o.tipo_texto = 'ficha';
  if v_id is null then
    return 0;
  end if;
  -- Mesma trava de `publicar_ficha_revisada_por_ia`: a retirada e a marca nunca andam juntas.
  perform 1 from acervo.ficha f where f.fonte_id = v_id for update;
  delete from acervo.publicacao_ia_ficha p where p.ficha_id = v_id;
  get diagnostics v_n = row_count;
  return v_n;
end
$$;

revoke all on function acervo.retirar_publicacao_ia_ficha(text) from public;
revoke all on function acervo.retirar_publicacao_ia_ficha(text) from jnf_app, jnf_assistente;
grant execute on function acervo.retirar_publicacao_ia_ficha(text) to jnf_carga;

-- ───────────────────────── política de linha (aditiva, só para o aplicativo) ─────────────────────────
-- Política de linha é aditiva por papel: as do `jnf_assistente` NÃO mudam. As novas são só `to jnf_app` e não pedem sessão
-- de Admin. A seção e o parágrafo (que só existem para texto integral) e o item de ficha herdam a visibilidade do pai.

alter table acervo.publicacao_ia_ficha enable row level security;
alter table acervo.publicacao_ia_afirmacao enable row level security;

-- A carga LÊ a marca (para não levar o conteúdo para trás, como a 0029 faz com a aprovação); escrever, só pela função.
drop policy if exists carga_le on acervo.publicacao_ia_ficha;
create policy carga_le on acervo.publicacao_ia_ficha for select to jnf_carga using (true);
drop policy if exists carga_le on acervo.publicacao_ia_afirmacao;
create policy carga_le on acervo.publicacao_ia_afirmacao for select to jnf_carga using (true);

drop policy if exists revisada_por_ia on acervo.publicacao_ia_ficha;
create policy revisada_por_ia on acervo.publicacao_ia_ficha for select to jnf_app
  using (acervo.ficha_publicada_por_ia(ficha_id));
drop policy if exists revisada_por_ia on acervo.publicacao_ia_afirmacao;
create policy revisada_por_ia on acervo.publicacao_ia_afirmacao for select to jnf_app
  using (acervo.publicacao_ia_vale(afirmacao_id));

drop policy if exists ficha_revisada_por_ia on acervo.fonte;
create policy ficha_revisada_por_ia on acervo.fonte for select to jnf_app
  using (tipo_texto = 'ficha' and acervo.ficha_publicada_por_ia(id));
drop policy if exists ficha_revisada_por_ia on acervo.ficha;
create policy ficha_revisada_por_ia on acervo.ficha for select to jnf_app
  using (acervo.ficha_publicada_por_ia(fonte_id));

drop policy if exists revisada_por_ia on acervo.citacao;
create policy revisada_por_ia on acervo.citacao for select to jnf_app
  using (acervo.publicacao_ia_vale(afirmacao_id));

-- ───────────────────────── a busca: ficha verificada OU publicada por IA ─────────────────────────
-- A 0021 inteira, trocando SÓ a condição de existência da ficha (a verificação do hash atual passa a ter a porta da marca).

create or replace function acervo.buscar_candidatos(
  p_termo text, p_niveis text[], p_limite integer, p_desloc integer
) returns table (
  pos bigint, total bigint, tipo text, modo text,
  fonte_id uuid, secao_id text, par_id text, item_id text
)
language sql stable security definer
set search_path = pg_catalog
as $$
  with q as (
    select websearch_to_tsquery('public.pt_unaccent', p_termo) as pt,
           websearch_to_tsquery('english', p_termo) as en
  ),
  sec_pt as (
    select s.id as secao_id, ts_rank(s.tsv_pt, q.pt) as r
      from acervo.fonte_secao s, q
     where s.tsv_pt @@ q.pt
  ),
  par_en as (
    select distinct on (p.secao_id) p.secao_id, p.id as par_id, ts_rank(p.tsv_en, q.en) as r
      from acervo.fonte_paragrafo p, q
     where p.tsv_en @@ q.en
     order by p.secao_id, ts_rank(p.tsv_en, q.en) desc, p.ordem
  ),
  secoes as (
    select coalesce(a.secao_id, b.secao_id) as secao_id, b.par_id,
           case when b.secao_id is null or (a.secao_id is not null and a.r >= b.r)
                then 'resumo-pt' else 'texto-en' end as modo,
           greatest(coalesce(a.r, 0), coalesce(b.r, 0)) as r
      from sec_pt a full join par_en b on b.secao_id = a.secao_id
  ),
  cand_secao as (
    select 'secao'::text as tipo, x.modo, f.id as fonte_id, x.secao_id, x.par_id,
           null::text as item_id, x.r, f.titulo as ftitulo, s.ordem as sordem
      from secoes x
      join acervo.fonte_secao s on s.id = x.secao_id
      join acervo.fonte f on f.id = s.fonte_id
     where f.tipo_texto = 'integral' and f.publicada
       and (p_niveis is null or f.nivel = any (p_niveis))
  ),
  f_tese as (
    select fi.fonte_id, ts_rank(fi.tsv_pt, q.pt) as r
      from acervo.ficha fi, q
     where fi.tsv_pt @@ q.pt
  ),
  f_item as (
    select distinct on (i.ficha_id) i.ficha_id as fonte_id, i.id as item_id, ts_rank(i.tsv_pt, q.pt) as r
      from acervo.ficha_item i, q
     where i.tsv_pt @@ q.pt
     order by i.ficha_id, ts_rank(i.tsv_pt, q.pt) desc, i.id
  ),
  fichas as (
    select coalesce(t.fonte_id, i.fonte_id) as fonte_id,
           case when t.fonte_id is null or (i.fonte_id is not null and i.r > t.r)
                then i.item_id end as item_id,
           greatest(coalesce(t.r, 0), coalesce(i.r, 0)) as r
      from f_tese t full join f_item i on i.fonte_id = t.fonte_id
  ),
  cand_ficha as (
    select 'ficha'::text as tipo, 'ficha'::text as modo, f.id as fonte_id, null::text as secao_id,
           null::text as par_id, x.item_id, x.r, f.titulo as ftitulo, 0::smallint as sordem
      from fichas x
      join acervo.fonte f on f.id = x.fonte_id
     where f.tipo_texto = 'ficha'
       and (p_niveis is null or f.nivel = any (p_niveis))
       and (
         exists (
           select 1
             from acervo.ficha fi
             join acervo.verificacao_ficha v on v.ficha_id = fi.fonte_id and v.ficha_hash = fi.conteudo_hash
            where fi.fonte_id = f.id)
         or exists (
           select 1
             from acervo.ficha fi
             join acervo.publicacao_ia_ficha p on p.ficha_id = fi.fonte_id and p.ficha_hash = fi.conteudo_hash
            where fi.fonte_id = f.id)
       )
  ),
  cand as (
    select * from cand_secao union all select * from cand_ficha
  ),
  ordenado as (
    select row_number() over (order by r desc, ftitulo, sordem, secao_id, fonte_id) as pos,
           count(*) over () as total, tipo, modo, fonte_id, secao_id, par_id, item_id
      from cand
  )
  select pos, total, tipo, modo, fonte_id, secao_id, par_id, item_id
    from ordenado
   where pos > p_desloc and pos <= p_desloc + p_limite
   order by pos
$$;

revoke all on function acervo.buscar_candidatos(text, text[], integer, integer) from public;
revoke all on function acervo.buscar_candidatos(text, text[], integer, integer) from jnf_carga, jnf_assistente;
grant execute on function acervo.buscar_candidatos(text, text[], integer, integer) to jnf_app;
