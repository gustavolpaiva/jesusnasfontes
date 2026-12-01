-- 0046 — Acervo: a porta de revisão da Ligação exige que as duas pontas da Passagem corrigida existam em `acervo.versiculo` (revisão cruzada da Fase 3, plano 03-69).
-- Idempotente. Sem segredo. Sem criar esquema. A 0043 já está aplicada e não é editada: esta migração REPÕE a função inteira (`create or replace`),
-- igual à da 0043 em tudo (`security definer`, `search_path` fixo, mesmas travas, mesmos códigos de erro), com UMA checagem a mais no ramo da Passagem:
--   22023  a Passagem corrigida aponta para um versículo que não existe (por exemplo 40999001, Mateus 999:1, que a faixa de 8 dígitos aceitava).
-- Os privilégios da função são reafirmados abaixo (a 0043 já os põe; `create or replace` os preserva, e o `revoke`/`grant` é idempotente).

create or replace function acervo.mapa_revisar_ligacao(
  p_sessao uuid, p_id uuid, p_acao text, p_hash text, p_novo_alvo jsonb default null
) returns jsonb
language plpgsql security definer
set search_path = pg_catalog
as $$
declare
  v_b_tipo text;
  v_novo_id text;
  v_novo_ini integer;
  v_novo_fim integer;
  v_anterior jsonb;
  v_l acervo.mapa_ligacao%rowtype;
begin
  if acervo.exigir_admin_mfa(p_sessao) is null then
    raise exception 'sessão sem segundo fator' using errcode = '42501';
  end if;
  perform acervo.exigir_leitura_confirmada();

  if p_acao is null or p_acao not in ('confirmar', 'corrigir', 'remover') then
    raise exception 'ação de revisão desconhecida' using errcode = '22023';
  end if;
  -- Confirmar e remover não levam alvo (ignorá-lo em silêncio esconderia um pedido de correção); corrigir exige um.
  if (p_acao = 'corrigir') <> (p_novo_alvo is not null) then
    raise exception 'o alvo é exigido para corrigir e proibido nas outras ações' using errcode = '22023';
  end if;

  -- Espia o tipo da ponta B SEM travar: decide qual alvo validar e se o Tema precisa ser travado antes da Ligação (item 6).
  select g.b_tipo into v_b_tipo from acervo.mapa_ligacao g where g.id = p_id;

  if p_acao = 'corrigir' and v_b_tipo is not null then
    if v_b_tipo = 'tema' then
      if jsonb_typeof(p_novo_alvo) is distinct from 'object'
         or (select count(*) from jsonb_object_keys(p_novo_alvo)) <> 1
         or jsonb_typeof(p_novo_alvo -> 'b_id') is distinct from 'string' then
        raise exception 'alvo de Tema mal formado' using errcode = '22023';
      end if;
      v_novo_id := p_novo_alvo ->> 'b_id';
      if v_novo_id !~ '^[a-z0-9_-]+$' then
        raise exception 'alvo de Tema mal formado' using errcode = '22023';
      end if;
      -- Tema ANTES da Ligação, a ordem da carga: o Tema não some nem muda sob esta decisão.
      perform 1 from acervo.mapa_tema t where t.id = v_novo_id for share;
      if not found then
        raise exception 'o Tema não existe' using errcode = '22023';
      end if;
    elsif v_b_tipo = 'passagem' then
      if jsonb_typeof(p_novo_alvo) is distinct from 'object'
         or (select count(*) from jsonb_object_keys(p_novo_alvo)) <> 2
         or jsonb_typeof(p_novo_alvo -> 'b_inicio') is distinct from 'number'
         or jsonb_typeof(p_novo_alvo -> 'b_fim') is distinct from 'number'
         or (p_novo_alvo ->> 'b_inicio') !~ '^[0-9]{8}$'
         or (p_novo_alvo ->> 'b_fim') !~ '^[0-9]{8}$' then
        raise exception 'alvo de Passagem mal formado' using errcode = '22023';
      end if;
      v_novo_ini := (p_novo_alvo ->> 'b_inicio')::integer;
      v_novo_fim := (p_novo_alvo ->> 'b_fim')::integer;
      if v_novo_ini < 40001001 or v_novo_fim > 43021025 or v_novo_ini > v_novo_fim
         or v_novo_ini / 1000000 <> v_novo_fim / 1000000
         or (v_novo_ini / 1000) % 1000 < 1 or v_novo_ini % 1000 < 1
         or (v_novo_fim / 1000) % 1000 < 1 or v_novo_fim % 1000 < 1 then
        raise exception 'Passagem fora dos quatro evangelhos ou mal formada' using errcode = '22023';
      end if;
      -- As DUAS pontas têm de ser versículos que existem (rodada 1 da revisão cruzada da Fase 3): a faixa de 8 dígitos aceitava Mateus 999:1.
      perform 1 from acervo.versiculo v where v.id = v_novo_ini;
      if not found then
        raise exception 'a Passagem não tem versículo de início' using errcode = '22023';
      end if;
      perform 1 from acervo.versiculo v where v.id = v_novo_fim;
      if not found then
        raise exception 'a Passagem não tem versículo de fim' using errcode = '22023';
      end if;
    else
      raise exception 'esta Ligação não se corrige por esta porta' using errcode = '22023';
    end if;
  end if;

  -- Trava a Ligação ANTES de ler o hash que decide: uma mudança concorrente (a carga, outra revisão) espera esta transação, e uma já em curso
  -- faz esta esperar, reler a linha nova e recusar com 40001.
  select * into v_l from acervo.mapa_ligacao g where g.id = p_id for update;
  if not found or v_l.origem <> 'inferida' then
    raise exception 'a Ligação não existe ou não é revisável' using errcode = '22023';
  end if;
  if v_l.b_tipo is distinct from v_b_tipo
     or v_l.estado_revisao = 'removida'
     or p_hash is distinct from v_l.conteudo_hash then
    raise exception 'a Ligação mudou desde a leitura' using errcode = '40001', hint = 'ligacao_mudou';
  end if;

  if p_acao = 'confirmar' and v_l.estado_revisao = 'confirmada' and v_l.exibir then
    -- Confirmar o que já está confirmado e à mostra não muda NADA (o hash cobre estado e `exibir`, não `revisado_em`): escrever aqui só
    -- avançaria `revisado_em`, que o hash não cobre, e duas revisões do mesmo hash (esta e uma remoção) venceriam juntas. Sem escrita não
    -- há versão nova a proteger: a confirmação é idempotente, devolve o estado atual e a ordem serial (esta, depois a outra) é válida.
    null;
  elsif p_acao = 'confirmar' then
    update acervo.mapa_ligacao g
       set estado_revisao = 'confirmada', exibir = true, revisado_em = now()
     where g.id = p_id
    returning * into v_l;
  elsif p_acao = 'remover' then
    update acervo.mapa_ligacao g
       set estado_revisao = 'removida', exibir = false, revisado_em = now()
     where g.id = p_id
    returning * into v_l;
  elsif v_b_tipo = 'tema' then
    if v_novo_id = v_l.b_id then
      raise exception 'o alvo já é o atual' using errcode = '22023';
    end if;
    -- Guarda a primeira inferência do método: corrigir de novo não a apaga.
    v_anterior := coalesce(v_l.valor_anterior, jsonb_build_object('b_id', v_l.b_id));
    update acervo.mapa_ligacao g
       set b_id = v_novo_id, valor_anterior = v_anterior,
           estado_revisao = 'corrigida', exibir = true, revisado_em = now()
     where g.id = p_id
    returning * into v_l;
  else
    if v_novo_ini = v_l.b_inicio and v_novo_fim = v_l.b_fim then
      raise exception 'o alvo já é o atual' using errcode = '22023';
    end if;
    v_anterior := coalesce(v_l.valor_anterior, jsonb_build_object('b_inicio', v_l.b_inicio, 'b_fim', v_l.b_fim));
    update acervo.mapa_ligacao g
       set b_inicio = v_novo_ini, b_fim = v_novo_fim, valor_anterior = v_anterior,
           estado_revisao = 'corrigida', exibir = true, revisado_em = now()
     where g.id = p_id
    returning * into v_l;
  end if;

  return jsonb_build_object(
    'estado_revisao', v_l.estado_revisao,
    'revisado_em', v_l.revisado_em,
    'valor_anterior', v_l.valor_anterior,
    'conteudo_hash', v_l.conteudo_hash);
end
$$;

revoke all on function acervo.mapa_revisar_ligacao(uuid, uuid, text, text, jsonb) from public;
revoke all on function acervo.mapa_revisar_ligacao(uuid, uuid, text, text, jsonb) from jnf_carga, jnf_assistente;
grant execute on function acervo.mapa_revisar_ligacao(uuid, uuid, text, text, jsonb) to jnf_app;

-- Falha alto se a reposição mudou o que a 0043 afirmou: `security definer`, `search_path` fixo e o aplicativo como único executor.
do $$
declare
  funcao regprocedure := 'acervo.mapa_revisar_ligacao(uuid, uuid, text, text, jsonb)'::regprocedure;
  p record;
begin
  select pr.prosecdef, pr.proconfig into p from pg_proc pr where pr.oid = funcao;
  if not p.prosecdef then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: a funcao de revisao da Ligacao nao e security definer';
  end if;
  if p.proconfig is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: a funcao de revisao da Ligacao nao tem search_path fixo em pg_catalog';
  end if;
  if has_function_privilege('public', funcao, 'execute')
     or has_function_privilege('jnf_carga', funcao, 'execute')
     or has_function_privilege('jnf_assistente', funcao, 'execute')
     or not has_function_privilege('jnf_app', funcao, 'execute') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: so o aplicativo executa a funcao de revisao da Ligacao';
  end if;
end
$$;
