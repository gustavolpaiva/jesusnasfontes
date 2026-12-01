import { sql } from "drizzle-orm";
import { z } from "zod";
import { comAssistente, type Tx } from "@/db/com-assistente";
import { idDeProvedor } from "./id-de-provedor";
import type { ClasseDeErro } from "./porta";

// Disjuntor por provedor (plano 03-58, T3.3, D-26, D-37, T-03-86).
//
// Com um motor só (D-37, sem reserva), o disjuntor é o que impede o produto de martelar um provedor fora do ar ou sem cota:
// a cota local não sabe do 429 do provedor. A Vercel roda várias instâncias, então o ESTADO e o RELÓGIO moram no banco
// (`acervo.assistente_provedor_estado`; `now()` do Postgres) e nunca na memória do processo: nenhum temporizador, nenhum mapa, nenhuma
// leitura do relógio do Node.
//
// Máquina de estados (cada transição é UM comando SQL condicional, atômico sob corrida):
//   fechado     --3 falhas seguidas (indisponivel, timeout, limite_de_taxa)-->  aberto  por 30 s
//   fechado     --autenticacao, ou limite_de_taxa com Retry-After-->           aberto  (30 s; ou o prazo do provedor, fixo)
//   aberto      --venceu `aberto_ate`, UMA tentativa ganha a sonda-->          meio_aberto
//   meio_aberto --sucesso-->  fechado (zera falhas e reaberturas)
//   meio_aberto --falha-->    aberto, com `30 s * 2^reaberturas`, no máximo 10 min (ou o Retry-After, fixo)
//
// A sonda tem PRAZO e DONO. Ao ganhá-la o `aberto_ate` passa a ser agora + 60 s: se a função da sonda morrer sem relatar, o estado não
// fica preso em `meio_aberto`; vencido o prazo, outra tentativa ganha a sonda (e ainda só uma). O próprio `aberto_ate` desse prazo,
// com microssegundos, é a FICHA da sonda: `podeChamar` a devolve em `sonda` e só o relato que a apresenta mexe no estado enquanto ele
// é `meio_aberto`. Um relato sem ficha ou com a ficha de uma sonda antiga (uma chamada que saiu antes de o disjuntor abrir, ou a
// sonda que perdeu o prazo) é ignorado: não reabre, não fecha e não libera uma segunda sonda viva (achado da rodada 1 do Codex).
//
// Com o disjuntor `aberto`, falha comum e sucesso atrasados também são ignorados (só Retry-After MAIOR estende o prazo, nunca o
// encurta). Erro do pedido ou nosso (`cota_esgotada`, `modelo_aposentado`, `pedido_invalido`, `resposta_invalida`) não diz nada do
// provedor e não toca o disjuntor.
//
// O que se grava é só estado, contagens e o NOME da classe da última falha (`motivo`): nenhum texto do provedor, do pedido nem da
// pergunta (D-26, T-03-85).

type Porta = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export const FALHAS_PARA_ABRIR = 3;
export const BASE_SEGUNDOS = 30;
export const TETO_SEGUNDOS = 600;
export const PRAZO_DA_SONDA_SEGUNDOS = 60;
/** O Retry-After vale inteiro (é o provedor quem manda esperar), mas um valor absurdo não prende o provedor por dias. */
export const RETRY_MAXIMO_MS = 86_400_000;
/** Teto do expoente: `30 * 2^n` já passou do teto de 10 min muito antes, e o número nunca estoura. */
const REABERTURAS_MAXIMAS = 30;
const FALHAS_MAXIMAS = 1_000_000;

export type EstadoDoDisjuntor = {
  provedor: string;
  estado: "fechado" | "aberto" | "meio_aberto";
  falhasSeguidas: number;
  reaberturas: number;
  /** ISO em UTC, no relógio do banco; nulo com o disjuntor fechado. */
  abertoAte: string | null;
  /** Só o nome da classe da última falha. */
  motivo: string | null;
};

/** `sonda` traz a FICHA da sonda: quem a ganhou a apresenta em `registrarSucesso` ou `registrarFalha`. Nos outros casos é `null`. */
export type Passagem =
  | { passagem: "sim" | "nao"; sonda: null }
  | { passagem: "sonda"; sonda: string };

/** O que cada classe de erro faz com o disjuntor. `Record` completo: classe nova na porta quebra a compilação até ser decidida. */
const EFEITO: Record<ClasseDeErro, "conta" | "imediata" | "ignora"> = {
  indisponivel: "conta",
  timeout: "conta",
  limite_de_taxa: "conta", // vira imediata quando traz Retry-After válido
  autenticacao: "imediata",
  cota_esgotada: "ignora",
  modelo_aposentado: "ignora",
  pedido_invalido: "ignora",
  resposta_invalida: "ignora",
};

const textoDoProvedor = idDeProvedor();
// A classe vai ao banco como texto: só o NOME de uma classe conhecida passa (objeto com `toString`, número e lista nunca).
const classeConhecida = z.enum(Object.keys(EFEITO) as [ClasseDeErro, ...ClasseDeErro[]]);
// A ficha da sonda é o instante `aberto_ate` em UTC com microssegundos, como o banco a formata.
const FORMATO_DA_FICHA = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';
const fichaDaSonda = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);

type Linha = {
  provedor: string;
  estado: EstadoDoDisjuntor["estado"];
  falhas: number | string;
  reaberturas: number | string;
  aberto_ate: string | null;
  motivo: string | null;
};

const COLUNAS = sql`e.provedor, e.estado, e.falhas_seguidas as falhas, e.reaberturas,
  to_char(e.aberto_ate at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as aberto_ate, e.motivo`;

function inteiro(valor: number | string, campo: string): number {
  const n = typeof valor === "string" ? Number(valor) : valor;
  if (!Number.isSafeInteger(n)) throw new Error(`valor ilegível no disjuntor (${campo})`);
  return n;
}

function paraEstado(l: Linha): EstadoDoDisjuntor {
  return {
    provedor: l.provedor,
    estado: l.estado,
    falhasSeguidas: inteiro(l.falhas, "falhas"),
    reaberturas: inteiro(l.reaberturas, "reaberturas"),
    abertoAte: l.aberto_ate,
    motivo: l.motivo,
  };
}

const FECHADO = (provedor: string): EstadoDoDisjuntor => ({
  provedor,
  estado: "fechado",
  falhasSeguidas: 0,
  reaberturas: 0,
  abertoAte: null,
  motivo: null,
});

/** Retry-After em ms: só número finito e positivo vale, arredondado para cima e limitado a 24 h. Qualquer outra coisa é ausente. */
function retryValido(retryAposMs: unknown): number | null {
  if (retryAposMs === undefined) return null;
  if (typeof retryAposMs !== "number") throw new Error("Retry-After precisa ser um número de ms");
  if (!Number.isFinite(retryAposMs) || retryAposMs <= 0) return null;
  return Math.min(Math.ceil(retryAposMs), RETRY_MAXIMO_MS);
}

export function fabricarDisjuntor(porta: Porta) {
  /** O estado do provedor; sem linha é fechado (o disjuntor nasce fechado e só ganha linha na primeira falha). */
  async function estadoDoDisjuntor(provedor: string): Promise<EstadoDoDisjuntor> {
    const p = textoDoProvedor.parse(provedor);
    return porta(async (tx) => {
      const r = await tx.execute<Linha>(sql`
        select ${COLUNAS} from acervo.assistente_provedor_estado e where e.provedor = ${p}::text`);
      const linha = r.rows[0];
      return linha ? paraEstado(linha) : FECHADO(p);
    });
  }

  /**
   * Pode chamar o provedor agora? `sim`: fechado. `nao`: aberto (ainda no prazo, ou outra tentativa já tem a sonda). `sonda`: esta
   * tentativa ganhou a troca depois de `aberto_ate` e DEVE chamar e relatar o resultado com a FICHA que vem junto (`registrarSucesso`
   * ou `registrarFalha`). Sob corrida o Postgres escolhe uma só: a segunda transação relê a linha já trocada, que agora tem prazo
   * no futuro.
   */
  async function podeChamar(provedor: string): Promise<Passagem> {
    const p = textoDoProvedor.parse(provedor);
    return porta(async (tx) => {
      const ganhou = await tx.execute<{ ficha: string }>(sql`
        update acervo.assistente_provedor_estado e
           set estado = 'meio_aberto',
               aberto_ate = now() + make_interval(secs => ${PRAZO_DA_SONDA_SEGUNDOS}::double precision)
         where e.provedor = ${p}::text
           and e.estado in ('aberto', 'meio_aberto')
           and (e.aberto_ate is null or e.aberto_ate <= now())
        returning to_char(e.aberto_ate at time zone 'UTC', ${FORMATO_DA_FICHA}::text) as ficha`);
      const ficha = ganhou.rows[0]?.ficha;
      if (ficha !== undefined) return { passagem: "sonda", sonda: String(ficha) };
      const r = await tx.execute<{ estado: string }>(sql`
        select e.estado from acervo.assistente_provedor_estado e where e.provedor = ${p}::text`);
      const estado = r.rows[0]?.estado;
      return {
        passagem: estado === undefined || estado === "fechado" ? "sim" : "nao",
        sonda: null,
      };
    });
  }

  /**
   * Relata uma falha do provedor. Devolve o estado resultante. Um único `insert ... on conflict do update` decide tudo: o Postgres
   * serializa as falhas simultâneas sobre a mesma linha, então a terceira (e só ela) abre. `sonda` é a ficha que `podeChamar`
   * devolveu a quem ganhou a sonda: com o disjuntor `meio_aberto`, relato sem a ficha atual é ignorado.
   */
  async function registrarFalha(
    provedor: string,
    classe: ClasseDeErro,
    retryAposMs?: number,
    sonda?: string,
  ): Promise<EstadoDoDisjuntor> {
    const p = textoDoProvedor.parse(provedor);
    const cl = classeConhecida.parse(classe);
    const ficha = sonda === undefined ? null : fichaDaSonda.parse(sonda);
    // O Retry-After só significa algo no 429; nas outras classes é ignorado.
    const retryMs = cl === "limite_de_taxa" ? retryValido(retryAposMs) : null;
    if (EFEITO[cl] === "ignora") return estadoDoDisjuntor(p);
    const imediata = EFEITO[cl] === "imediata" || retryMs !== null;
    // Relato que não vale: o disjuntor está aberto, ou está meio aberto e o relato não traz a ficha da sonda de agora.
    const fichaVale = sql`(${ficha}::timestamptz is not null and e.aberto_ate = ${ficha}::timestamptz)`;
    const ignorado = sql`(e.estado = 'aberto' or (e.estado = 'meio_aberto' and not ${fichaVale}))`;
    // Reaberturas depois desta falha: a sonda que falha reabre com uma a mais; qualquer outro caso mantém.
    const novasReaberturas = sql`(case when e.estado = 'meio_aberto' and not ${ignorado} then least(e.reaberturas + 1, ${REABERTURAS_MAXIMAS}::integer) else e.reaberturas end)`;
    const abre = sql`(e.estado = 'meio_aberto' or ${imediata}::boolean or e.falhas_seguidas + 1 >= ${FALHAS_PARA_ABRIR}::integer)`;
    const prazoCrescente = sql`least(${BASE_SEGUNDOS}::double precision * power(2::double precision, ${novasReaberturas}), ${TETO_SEGUNDOS}::double precision)`;
    const retrySegundos = sql`(${retryMs}::double precision / 1000.0)`;
    const prazoNovo = retryMs === null ? prazoCrescente : retrySegundos;
    return porta(async (tx) => {
      const r = await tx.execute<Linha>(sql`
        insert into acervo.assistente_provedor_estado as e (provedor, estado, falhas_seguidas, aberto_ate, reaberturas, motivo)
        values (
          ${p}::text,
          case when ${imediata}::boolean then 'aberto' else 'fechado' end,
          1,
          case when ${imediata}::boolean
               then now() + make_interval(secs => ${retryMs === null ? sql`${BASE_SEGUNDOS}::double precision` : retrySegundos})
               else null end,
          0,
          ${cl}::text)
        on conflict (provedor) do update set
          estado = case when ${ignorado} then e.estado when ${abre} then 'aberto' else 'fechado' end,
          falhas_seguidas = case when ${ignorado} then e.falhas_seguidas
                                 else least(e.falhas_seguidas + 1, ${FALHAS_MAXIMAS}::integer) end,
          reaberturas = ${novasReaberturas},
          aberto_ate = case
            when ${ignorado} then ${
              retryMs === null
                ? sql`e.aberto_ate`
                : sql`(case when e.estado = 'aberto' then greatest(e.aberto_ate, now() + make_interval(secs => ${retrySegundos})) else e.aberto_ate end)`
            }
            when ${abre} then now() + make_interval(secs => ${prazoNovo})
            else e.aberto_ate end,
          motivo = case when ${ignorado} then e.motivo else ${cl}::text end
        returning ${COLUNAS}`);
      const linha = r.rows[0];
      if (!linha) throw new Error("o disjuntor não devolveu o estado");
      return paraEstado(linha);
    });
  }

  /**
   * Relata um sucesso. Com o disjuntor fechado zera as falhas seguidas; com ele `meio_aberto`, só o relato que traz a FICHA da sonda
   * de agora o fecha (e zera as reaberturas); com ele aberto, ou com a ficha de outra sonda, não faz nada (respeita o prazo do
   * provedor). No caminho saudável (fechado, sem falha) não escreve: o provedor sadio não disputa a linha.
   */
  async function registrarSucesso(provedor: string, sonda?: string): Promise<void> {
    const p = textoDoProvedor.parse(provedor);
    const ficha = sonda === undefined ? null : fichaDaSonda.parse(sonda);
    await porta(async (tx) => {
      await tx.execute(sql`
        update acervo.assistente_provedor_estado e
           set estado = 'fechado', falhas_seguidas = 0, reaberturas = 0, aberto_ate = null, motivo = null
         where e.provedor = ${p}::text
           and ((e.estado = 'meio_aberto' and ${ficha}::timestamptz is not null and e.aberto_ate = ${ficha}::timestamptz)
                or (e.estado = 'fechado'
                    and (e.falhas_seguidas <> 0 or e.reaberturas <> 0 or e.aberto_ate is not null or e.motivo is not null)))`);
    });
  }

  return { podeChamar, registrarFalha, registrarSucesso, estadoDoDisjuntor };
}

export const { podeChamar, registrarFalha, registrarSucesso, estadoDoDisjuntor } =
  fabricarDisjuntor(comAssistente);
