-- 0066 — Localizador da ficha: onde, na obra, o item aponta (página, verbete, testemunho, versículo ou seção).
-- Idempotente. Sem segredo. A coluna herda as políticas e os privilégios da tabela e preserva o hash das fichas com localizador pagina.
-- Fichas existentes ficam com 'pagina', que é o que sempre foram.

alter table acervo.ficha add column if not exists localizador text not null default 'pagina';
alter table acervo.ficha drop constraint if exists ficha_localizador_valido;
alter table acervo.ficha add constraint ficha_localizador_valido
  check (localizador in ('pagina', 'verbete', 'testemunho', 'versiculo', 'secao'));

-- O localizador semântico integra o hash; pagina mantém a serialização anterior byte a byte.
create or replace function acervo.hash_da_ficha(
  p_fonte_id uuid, p_ano smallint, p_editora text, p_edicao_consultada text, p_tese_pt text, p_idioma_trechos text, p_localizador text
) returns text
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  f record;
  itens text;
begin
  select slug, titulo, autor, limites_pt into f from acervo.fonte where id = p_fonte_id;
  if not found then
    raise exception 'ficha sem Fonte' using errcode = '23503';
  end if;
  select coalesce(string_agg(
           '[' || acervo.json_de_texto(i.id) || ','
               || acervo.json_de_texto(acervo.hash_do_item(
                    i.tipo, i.texto_pt, i.pagina_inicio, i.pagina_fim, i.pagina_texto,
                    i.trecho_original, i.idioma_trecho)) || ']',
           ',' order by i.tipo, i.ordem), '')
    into itens
    from acervo.ficha_item i
   where i.ficha_id = p_fonte_id;
  return encode(sha256(convert_to(
    '["jnf-ficha-v1",'
    || acervo.json_de_texto(f.slug) || ','
    || acervo.json_de_texto(f.titulo) || ','
    || acervo.json_de_texto(f.autor) || ','
    || coalesce(p_ano::text, 'null') || ','
    || acervo.json_de_texto(p_editora) || ','
    || acervo.json_de_texto(p_edicao_consultada) || ','
    || acervo.json_de_texto(p_tese_pt) || ','
    || acervo.json_de_texto(f.limites_pt) || ','
    || acervo.json_de_texto(p_idioma_trechos) || ','
    || '[' || itens || ']'
    || case when p_localizador = 'pagina' then '' else ',' || acervo.json_de_texto(p_localizador) end
    || ']',
    'UTF8')), 'hex');
end
$$;

revoke all on function acervo.hash_da_ficha(uuid, smallint, text, text, text, text, text) from public;

-- Preserva a assinatura usada pelos chamadores que leem uma ficha já gravada.
create or replace function acervo.hash_da_ficha(
  p_fonte_id uuid, p_ano smallint, p_editora text, p_edicao_consultada text, p_tese_pt text, p_idioma_trechos text
) returns text
language sql security definer
set search_path = pg_catalog
as $$
  select acervo.hash_da_ficha(
    p_fonte_id, p_ano, p_editora, p_edicao_consultada, p_tese_pt, p_idioma_trechos,
    coalesce((select localizador from acervo.ficha where fonte_id = p_fonte_id), 'pagina'))
$$;
revoke all on function acervo.hash_da_ficha(uuid, smallint, text, text, text, text) from public;

-- BEFORE INSERT/UPDATE precisa usar NEW: a linha ainda não está visível na tabela.
create or replace function acervo.ficha_calcula_hash() returns trigger
language plpgsql security definer
set search_path = pg_catalog
as $$
begin
  new.conteudo_hash := acervo.hash_da_ficha(
    new.fonte_id, new.ano, new.editora, new.edicao_consultada, new.tese_pt, new.idioma_trechos, new.localizador);
  if tg_op = 'UPDATE' and new.conteudo_hash is distinct from old.conteudo_hash then
    new.atualizado_em := now();
  end if;
  return new;
end
$$;

revoke all on function acervo.ficha_calcula_hash() from public;
