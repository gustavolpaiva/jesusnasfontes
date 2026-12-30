-- 0066 — Localizador da ficha: onde, na obra, o item aponta (página, verbete, testemunho ou versículo).
-- Idempotente. Sem segredo. A coluna herda as políticas e os privilégios da tabela e não entra no hash da ficha.
-- Fichas existentes ficam com 'pagina', que é o que sempre foram.

alter table acervo.ficha add column if not exists localizador text not null default 'pagina';
alter table acervo.ficha drop constraint if exists ficha_localizador_valido;
alter table acervo.ficha add constraint ficha_localizador_valido
  check (localizador in ('pagina', 'verbete', 'testemunho', 'versiculo'));
