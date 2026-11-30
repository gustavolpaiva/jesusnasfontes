-- 0040 — Acervo: a coluna gerada da busca do Mapa, sobre o texto da edição exibida dos quatro evangelhos (plano 03-04, D-19, MAPA-01).
-- Idempotente. Sem segredo. Não toca privilégio: `acervo.texto_versiculo` já é legível pelo aplicativo (texto bíblico é dado público de
-- referência, sem política de linha) e a coluna nova é derivada só desse texto, então não expõe nada que a tabela já não exponha.
--
-- O desenho é o de `tsv_en` da 0021: a coluna é CONDICIONAL (`case ... else ''::tsvector end`). Só os versículos buscáveis — o texto da
-- edição exibida, de Mateus 1:1 (40001001) a João 21:25 (43021025), 3.779 versículos — guardam vetor; todas as outras linhas (os outros
-- livros e a outra edição) guardam o vetor vazio e custam quase nada no índice GIN. Dispensa o índice parcial, que o planejador poderia
-- não usar.
--
-- A edição exibida é `n4` (`data/datasets.yaml`, `biblia-livre.edicao_exibida`, escolha do dono em 19/11/2026), cujo `acervo.texto.id` é
-- `blivre-n4` (`textoIdDe` em scripts/ingest/carregar-biblia.ts). Trocar a edição exibida exige uma NOVA migração (a expressão de uma
-- coluna gerada não pode ser alterada no lugar: coluna nova, índice novo, a antiga some). Esta não é editada.
--
-- Atenção: `alter table ... add column ... generated ... stored` reescreve a tabela inteira (bloqueio exclusivo durante a reescrita).
-- A Bíblia inteira tem ~31 mil versículos por edição; a reescrita é de segundos, no passo de migração do build, e não volta sem outra
-- migração (o índice abaixo é criado depois dela).

alter table acervo.texto_versiculo add column if not exists tsv_mapa tsvector generated always as (
  case
    when texto_id = 'blivre-n4' and versiculo_id between 40001001 and 43021025
      then to_tsvector('public.pt_unaccent', conteudo)
    else ''::tsvector
  end
) stored;

create index if not exists texto_versiculo_tsv_mapa_gin on acervo.texto_versiculo using gin (tsv_mapa);
