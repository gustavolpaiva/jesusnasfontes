import { sql } from "drizzle-orm";
import { obterDb } from "@/db/cliente";
import { codificarCursor, decodificarCursor } from "@/lib/cursor-de-pagina";

// Lista de convites por página (16/12/2026). Sem `exigirAdmin` aqui: quem chama (consultas.ts) exige o Admin com segundo fator; o
// núcleo existe para o teste de integração. A lista inteira crescia sem limite: o cadastro aberto cria uma linha de convite por
// cadastro público, e no fim da suíte e2e a tela tinha 1.871 linhas com dois botões cada.

export type EstadoDoConvite = "pendente" | "aceito" | "revogado";

export type ConviteListado = {
  id: string;
  email: string;
  estado: EstadoDoConvite;
  criadoEm: Date;
  aceitoEm: Date | null;
  revogadoEm: Date | null;
  // O convite de quem está olhando a lista: sem ações (não dá para se revogar nem se reenviar).
  proprio: boolean;
};

export type PaginaDeConvites = { convites: ConviteListado[]; proximo: string | null };

export const CONVITES_POR_PAGINA = 50;

const ESTADOS: readonly string[] = ["pendente", "aceito", "revogado"];
const VAZIA: PaginaDeConvites = { convites: [], proximo: null };

type Linha = {
  id: string;
  email_norm: string;
  estado: string;
  criado_em: string;
  aceito_em: string | null;
  revogado_em: string | null;
  chave: string;
};

/** Do mais recente ao mais antigo, desempate pelo id. Cursor adulterado devolve a página vazia SEM consulta. */
export async function listarConvitesNucleo({
  depois,
  porPagina = CONVITES_POR_PAGINA,
  emailDoAdmin = null,
}: {
  depois: string | null;
  porPagina?: number;
  emailDoAdmin?: string | null;
}): Promise<PaginaDeConvites> {
  let alvo = null;
  if (depois !== null) {
    alvo = decodificarCursor(depois);
    if (alvo === null) return VAZIA;
  }
  const filtro =
    alvo === null
      ? sql`true`
      : sql`(criado_em, id) < (${alvo.instante}::timestamptz, ${alvo.id}::uuid)`;
  const r = await obterDb().execute(sql`
    select id::text as id, email_norm, estado, criado_em, aceito_em, revogado_em, criado_em::text as chave
      from admin.convite
     where ${filtro}
     order by criado_em desc, id desc
     limit ${porPagina + 1}`);
  const linhas = r.rows as Linha[];
  const haMais = linhas.length > porPagina;
  const visiveis = haMais ? linhas.slice(0, porPagina) : linhas;
  const ultima = visiveis[visiveis.length - 1];
  return {
    convites: visiveis.map((l) => ({
      id: l.id,
      email: l.email_norm,
      estado: (ESTADOS.includes(l.estado) ? l.estado : "pendente") as EstadoDoConvite,
      criadoEm: new Date(l.criado_em),
      aceitoEm: l.aceito_em === null ? null : new Date(l.aceito_em),
      revogadoEm: l.revogado_em === null ? null : new Date(l.revogado_em),
      proprio: emailDoAdmin !== null && l.email_norm === emailDoAdmin,
    })),
    proximo:
      haMais && ultima !== undefined
        ? codificarCursor({ instante: ultima.chave, id: ultima.id })
        : null,
  };
}

/** Total e pendentes contados no banco: o título e o painel não dependem da página carregada. */
export async function contarConvitesNucleo(): Promise<{ total: number; pendentes: number }> {
  const r = await obterDb().execute(sql`
    select count(*)::int as total, (count(*) filter (where estado = 'pendente'))::int as pendentes
      from admin.convite`);
  const linha = r.rows[0] as { total: number; pendentes: number };
  return { total: linha.total, pendentes: linha.pendentes };
}
