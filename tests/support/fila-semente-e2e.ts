// Uma Ligação de Tema pendente PRÓPRIA do plano 03-52 para a fila do Admin (cada spec semeia a sua e nunca afirma total). Mateus 26
// (computador) ou 27 (celular): capítulos que os outros specs da fila não usam. Idempotente e seguro entre os dois projetos.

import { ELEMENTOS } from "./mapa-semente";

export async function semearLigacaoDaFila(
  projeto: string,
  quem: string,
  opcoes: { exibir?: boolean } = {},
): Promise<string> {
  const { default: pg } = await import("pg");
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL_OWNER });
  await c.connect();
  try {
    const capitulo = projeto === "celular" ? 27 : 26;
    const inicio = 40_000_000 + capitulo * 1000 + 51;
    const r = await c.query<{ id: string }>(
      `insert into acervo.mapa_ligacao
         (tipo, a_inicio, a_fim, b_tipo, b_id, origem, conjunto_ou_metodo, versao_do_dado, estado_revisao, exibir, chave_natural)
       values ('tema', $1::int, $1::int, 'tema', '${ELEMENTOS.temas.fila.id}', 'inferida', 'tema-dois-modelos', 'teste',
               'nao_revisada', $2::boolean, $3)
       on conflict (chave_natural) do update set estado_revisao = 'nao_revisada', exibir = excluded.exibir,
         revisado_em = null, valor_anterior = null, b_id = excluded.b_id
       returning id`,
      [inicio, opcoes.exibir ?? false, `e2e-52-${quem}-${projeto}`],
    );
    return (r.rows[0] as { id: string }).id;
  } finally {
    await c.end();
  }
}
