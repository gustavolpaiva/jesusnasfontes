-- 0043 — Acervo: a única porta que muda o estado de revisão da Ligação inferida do Mapa (plano 03-06, D-06 e D-04; MAPA-09).
-- Idempotente. Sem segredo. Sem criar esquema. A 0042 já está aplicada e não é editada.
--
--   acervo.mapa_revisar_ligacao(sessao, id, acao, hash, novo_alvo)   o Admin confirmou, corrigiu ou removeu UMA Ligação inferida, para ESTE hash
--
-- É `security definer` de jnf_migra (dono da tabela, que não é `force`: o dono ignora a política de linha, e é assim que o estado é gravado),
-- reexige a sessão de um Admin com segundo fator (`acervo.exigir_admin_mfa`, 42501 se não houver) e só `jnf_app` a executa. A carga e o Assistente
-- não a executam; o aplicativo continua sem escrever a tabela (0042). Molde: `acervo.verificar_ficha` (0020), com a ordem de trava das 0034 e 0035.
--
-- Códigos de erro (a tela os distingue sem ler texto do banco):
--   42501  sessão sem segundo fator (inexistente, vencida, de Estudante ou de geração antiga); vem ANTES de qualquer outra checagem, para a
--          sessão sem direito não aprender se a Ligação existe
--   0A000  transação fora de READ COMMITTED (a decisão lê outras linhas; ver 0019)
--   22023  pedido inválido: ação fora de confirmar, corrigir e remover; alvo ausente, sobrando ou mal formado; alvo igual ao atual; Tema que não
--          existe; Passagem fora dos quatro evangelhos; Ligação inexistente ou EXTRAÍDA (só a inferida é revisável, D-17)
--   40001  a Ligação mudou desde a leitura (hash velho, ou estado já `removida`), com a dica `ligacao_mudou`
--
-- Contrato:
--   1. Remover e corrigir são ESTADOS da linha, nunca `delete` (D-06). `removida` é terminal: a linha fica, o Estudante deixa de vê-la (0042) e a
--      carga não a ressuscita (plano 03-18); qualquer ato sobre ela é 40001.
--   2. `confirmar` e `corrigir` põem `exibir = true` (o Admin viu e decidiu: é assim que um Tema escondido pelo limiar ou pela discordância chega
--      ao Estudante); `remover` põe `exibir = false`. Nada disso muda `origem`, `conjunto_ou_metodo` nem `chave_natural`.
--   3. `corrigir` troca só o ALVO (a ponta B) e guarda em `valor_anterior` o que o MÉTODO inferiu: uma segunda correção não apaga a primeira
--      inferência. Tema: `{"b_id"}` contra `acervo.mapa_tema`. Passagem: `{"b_inicio", "b_fim"}` com 8 dígitos, dentro de 40001001 a 43021025,
--      no mesmo evangelho, em ordem, com capítulo e versículo diferentes de zero. Pessoa e Lugar não se corrigem por aqui.
--   4. Nenhuma coluna nova, nenhuma linha em `admin.registro_verificacao`, nenhum id de usuário ou de sessão gravado: só `revisado_em` (D-04).
--   5. Concorrência: o hash que decide é o da linha TRAVADA (`for update`), nunca o do chamador. Duas revisões do mesmo hash serializam na trava, a
--      segunda acorda, relê o hash novo (READ COMMITTED) e recebe 40001: exatamente uma vence. A carga que escreve a linha também a trava, então
--      uma mudança dela entre a leitura do Admin e o ato faz o ato falhar.
--      Exceção deliberada: `confirmar` sobre uma Ligação já `confirmada` e à mostra não escreve nada e devolve o estado atual (idempotente). O hash
--      não cobre `revisado_em`; escrever ali avançaria só essa data, sem trocar o hash, e uma remoção com o mesmo hash venceria depois (rodada 1
--      do Codex). Sem escrita não há versão nova a proteger, e a ordem serial (confirmação sem efeito, depois a remoção) é válida.
--   6. Ordem de trava igual à da carga: o Tema (FOR SHARE) ANTES da Ligação (FOR UPDATE). A carga grava o Tema e depois a Ligação; a função
--      que travasse a Ligação e só então o Tema formaria ciclo com ela (40P01). Para isso a função espia o tipo da ponta B sem travar, trava o Tema
--      e só depois a Ligação; o tipo da ponta B é conferido de novo sob a trava.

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

-- ───────────────────────── autoverificação ─────────────────────────

-- Falha alto, com a função e o papel na mensagem e nunca valor nenhum, se a porta ficou fora da matriz:
--   - a função existe, é `security definer`, tem `search_path` fixo e é de um dono que não é papel da aplicação;
--   - só o aplicativo a executa, sem repasse, nem pelo público nem por papel de que seja membro (a carga e o Assistente não a alcançam);
--   - nenhum dos três papéis da aplicação é membro de papel algum: `SET ROLE` alcança o que `has_function_privilege` não vê.
do $$
declare
  funcao regprocedure := 'acervo.mapa_revisar_ligacao(uuid, uuid, text, text, jsonb)'::regprocedure;
  p record;
  a record;
  r record;
  papel text;
begin
  -- Papéis alcançáveis: quem é membro de outro papel (mesmo sem herdar, basta `SET ROLE`) ganha os privilégios dele, e `has_function_privilege`
  -- não vê o que só `SET ROLE` alcança. A carga, por exemplo, executaria a função como `jnf_app`. Mesma recusa da 0042.
  for r in
    select m.member::regrole::text as de, m.roleid::regrole::text as para
      from pg_auth_members m
     where m.member in ('jnf_app'::regrole, 'jnf_carga'::regrole, 'jnf_assistente'::regrole)
     order by 1, 2
  loop
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e membro do papel %s', r.de, r.para);
  end loop;

  select pr.prosecdef, pr.proconfig, pr.proowner into p from pg_proc pr where pr.oid = funcao;
  if not p.prosecdef then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: a funcao de revisao da Ligacao nao e security definer';
  end if;
  if p.proconfig is distinct from array['search_path=pg_catalog'] then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: a funcao de revisao da Ligacao nao tem search_path fixo em pg_catalog';
  end if;
  if p.proowner in ('jnf_app'::regrole::oid, 'jnf_carga'::regrole::oid, 'jnf_assistente'::regrole::oid) then
    raise exception using errcode = '42501',
      message = format('privilegio fora da matriz: papel %s e dono da funcao de revisao da Ligacao', p.proowner::regrole);
  end if;

  for a in
    select x.grantee, x.privilege_type, x.is_grantable
      from pg_proc pr, aclexplode(coalesce(pr.proacl, acldefault('f', pr.proowner))) x
     where pr.oid = funcao
  loop
    if a.grantee = 0 then
      raise exception using errcode = '42501',
        message = 'privilegio fora da matriz: o publico (PUBLIC) executa a funcao de revisao da Ligacao';
    end if;
    if a.grantee <> p.proowner and a.grantee <> 'jnf_app'::regrole::oid then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s tem privilegio na funcao de revisao da Ligacao', a.grantee::regrole);
    end if;
    if a.grantee <> p.proowner and (a.is_grantable or a.privilege_type <> 'EXECUTE') then
      raise exception using errcode = '42501',
        message = 'privilegio fora da matriz: o aplicativo tem mais que EXECUTE, ou o repasse, na funcao de revisao da Ligacao';
    end if;
  end loop;

  -- O que cada papel de fato alcança (inclui o que veio de papel de que é membro).
  foreach papel in array array['jnf_carga', 'jnf_assistente'] loop
    if has_function_privilege(papel, funcao, 'execute') then
      raise exception using errcode = '42501',
        message = format('privilegio fora da matriz: papel %s executa a funcao de revisao da Ligacao', papel);
    end if;
  end loop;
  if not has_function_privilege('jnf_app', funcao, 'execute') then
    raise exception using errcode = '42501',
      message = 'privilegio fora da matriz: o aplicativo nao executa a funcao de revisao da Ligacao';
  end if;
end
$$;
