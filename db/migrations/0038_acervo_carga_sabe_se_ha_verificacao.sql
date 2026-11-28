-- 0038 — Acervo: a carga pode saber, por uma pergunta de sim ou não, se uma ficha tem verificação humana válida (plano 02-28, D-26).
-- Idempotente. Sem segredo. A 0037 já está aplicada e não é editada.
--
-- O passo do build que carrega as fichas versionadas nunca pode sobrescrever o conteúdo de uma ficha que um Admin verificou: a ficha
-- mudaria de hash e a verificação deixaria de valer em silêncio. Para recusar essa carga, ela precisa saber SE a ficha está verificada,
-- mas o papel de carga não lê a evidência (a política de linha da 0017 só a dá ao aplicativo e ao Assistente) e continua não lendo: a
-- função devolve só um booleano, para um slug, e nada mais (nem data, nem o hash, nem quem). Só `jnf_carga` a executa.

create or replace function acervo.ficha_verificada_por_humano(p_slug text) returns boolean
language sql stable security definer
set search_path = pg_catalog
as $$
  select exists (
    select 1
      from acervo.fonte o
      join acervo.ficha f on f.fonte_id = o.id
      join acervo.verificacao_ficha v on v.ficha_id = f.fonte_id and v.ficha_hash = f.conteudo_hash
     where o.slug = p_slug and o.tipo_texto = 'ficha')
$$;

revoke all on function acervo.ficha_verificada_por_humano(text) from public;
revoke all on function acervo.ficha_verificada_por_humano(text) from jnf_app, jnf_assistente;
grant execute on function acervo.ficha_verificada_por_humano(text) to jnf_carga;
