import "server-only";
import { sql } from "drizzle-orm";
import { obterDb } from "@/db/cliente";
import { comAdmin } from "@/db/com-admin";
import { registrarErro } from "@/lib/registro";

// A LEITURA da chave do cadastro aberto (ABRE-01; AD6-09, AD6-31). A aplicação também falha FECHADA: qualquer coisa que não seja
// exatamente uma linha com `v === true` (erro de conexão, permissão ou tempo, linha ausente, duas linhas, valor nulo, texto,
// número) vale FALSO. Só o código do erro vai ao registro, nunca a mensagem. Nenhuma escrita neste arquivo: a única porta que
// muda a chave é `alterar-chave.ts`.

type Executor = { execute: (consulta: ReturnType<typeof sql>) => Promise<{ rows: unknown[] }> };
type Porta = typeof comAdmin;

/** `leitor` é injetável para os testes; o padrão é o cliente do papel da aplicação. */
export async function cadastroAberto({
  leitor = () => obterDb() as unknown as Executor,
}: {
  leitor?: () => Executor;
} = {}): Promise<boolean> {
  try {
    const r = await leitor().execute(sql`select admin.cadastro_aberto() as v`);
    if (!Array.isArray(r?.rows) || r.rows.length !== 1) return false;
    return (r.rows[0] as { v?: unknown } | null)?.v === true;
  } catch (erro) {
    registrarErro("cadastro-aberto-leitura", erro);
    return false;
  }
}

export type MudancaDaChave = {
  aberto: boolean;
  em: string;
  referencia: string | null;
  /** Rótulo, nunca e-mail nem id: `Admin`, ou `conta apagada` quando a conta saiu. */
  por: "Admin" | "conta apagada";
};

export type EstadoDaChave = {
  aberto: boolean;
  textoJuridicoLiberado: boolean;
  alteradoEm: string | null;
  historico: MudancaDaChave[];
};

export const LIMITE_DO_HISTORICO = 20;

type LinhaConfig = { aberto: boolean; liberado: boolean; alterado_em: string | null };
type LinhaHistorico = {
  aberto: boolean;
  em: string;
  referencia_da_ordem: string | null;
  por: string | null;
};

/** O estado e as últimas mudanças, para a tela do Admin. O histórico só chega a sessão de Admin com segundo fator (política do banco). */
export async function lerEstadoDaChave(
  sessaoId: string,
  { porta = comAdmin }: { porta?: Porta } = {},
): Promise<EstadoDaChave> {
  return porta(
    sessaoId,
    async (tx) => {
      const c = await tx.execute(sql`
        select aberto, texto_juridico_liberado as liberado, alterado_em::text as alterado_em
          from admin.cadastro_aberto_config`);
      const h = await tx.execute(sql`
        select aberto, em::text as em, referencia_da_ordem, por::text as por
          from admin.cadastro_aberto_historico
         order by em desc, id desc
         limit ${LIMITE_DO_HISTORICO}`);
      const cfg = c.rows[0] as LinhaConfig | undefined;
      // A linha é única por desenho (0061). Sem ela o painel não pode fabricar "Desligado / Nunca foi ligado": erra, e a tela mostra o estado de erro.
      if (cfg === undefined) throw new Error("configuração do cadastro aberto ausente");
      return {
        aberto: cfg.aberto === true,
        textoJuridicoLiberado: cfg.liberado === true,
        alteradoEm: cfg.alterado_em ?? null,
        historico: (h.rows as LinhaHistorico[]).map((l) => ({
          aberto: l.aberto,
          em: l.em,
          referencia: l.referencia_da_ordem,
          por: l.por === null ? ("conta apagada" as const) : ("Admin" as const),
        })),
      };
    },
    { instantaneo: true },
  );
}
