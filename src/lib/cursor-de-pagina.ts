// Cursor de paginação (instante, id) em base64url. O instante é o texto do banco (`coluna::text`), com toda a precisão: o `Date` do JS
// perderia os microssegundos e o cursor pularia ou repetiria linhas criadas no mesmo milissegundo. Vem do navegador: é validado
// inteiro (forma, calendário e uuid) antes de ir ao banco, e vai por parâmetro, nunca montado em SQL.
// debt: propostas-de-fonte/admin-leitura, retornos/admin-leitura e cadastro-aberto/moderacao-leitura têm cópias locais destas funções.

const INSTANTE =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?([+-])(\d{2})(?::(\d{2}))?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BASE64URL = /^[A-Za-z0-9_-]{1,200}$/;

export type CursorDePagina = { instante: string; id: string };

/** Cada parte vale por FATO (calendário com bissexto, relógio, deslocamento na faixa do PostgreSQL), não pela forma. */
function calendarioValido(instante: string): boolean {
  const m = INSTANTE.exec(instante);
  if (!m) return false;
  const [ano, mes, dia, hora, min, seg, , dh, dm] = [
    ...m.slice(1, 7).map(Number),
    m[7],
    Number(m[8]),
    m[9] === undefined ? 0 : Number(m[9]),
  ] as [number, number, number, number, number, number, string, number, number];
  if (ano < 1 || hora > 23 || min > 59 || seg > 59) return false;
  // O PostgreSQL aceita deslocamento de até 15:59 para cada lado.
  if (dh > 15 || dm > 59) return false;
  const d = new Date(0);
  d.setUTCFullYear(ano, mes - 1, dia);
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

export function codificarCursor(c: CursorDePagina): string {
  return Buffer.from(`${c.instante}|${c.id}`, "utf8").toString("base64url");
}

export function decodificarCursor(bruto: string): CursorDePagina | null {
  try {
    if (!BASE64URL.test(bruto)) return null;
    const partes = Buffer.from(bruto, "base64url").toString("utf8").split("|");
    if (partes.length !== 2) return null;
    const [instante, id] = partes as [string, string];
    if (!calendarioValido(instante) || !UUID.test(id)) return null;
    return { instante, id };
  } catch {
    return null;
  }
}
