import { chaveDe } from "../limite";
import { lerEmail } from "../normalizar-email";

// Contrato do cadastro aberto (ABRE-04, ABRE-06, ABRE-07; AD6-14, AD6-23). Módulo puro: nada aqui lê banco, rede ou arquivo.
// Os números são PROVISÓRIOS (AD6-14). Rede e e-mail vivem em `admin.tentativa` (constantes daqui); o teto diário e o da fila
// vivem na migração 0063 (mudá-los exige nova migração) e entram aqui só para o handoff e para o teste os conferir.

export const LIMITES_DO_CADASTRO = Object.freeze({
  /** Pedidos por rede (IP resumido) por dia. */
  redePorDia: { maximo: 3, janela: 86_400 },
  /** Pedidos por e-mail em 10 minutos (o mesmo número de `LIMITES.pedidoPorEmail`). */
  emailPorJanela: { maximo: 3, janela: 600 },
  /** Contas novas por dia de Brasília, imposto pelo gatilho da 0063. */
  contasPorDia: 50,
  /** Contas esperando o Admin ao mesmo tempo, imposto pelo gatilho da 0063. */
  fila: 200,
});

/** Chaves próprias do cadastro: nunca colidem com `pedido-ip` e `pedido-email` da entrada (o contador de uma não gasta o da outra). */
export const chaveDoCadastroPorRede = (ip: string) => chaveDe("cadastro-ip", ip);
export const chaveDoCadastroPorEmail = (email: string) => chaveDe("cadastro-email", email);

export type EmailDoCadastro =
  | { ok: true; email: string }
  | { ok: false; erro: "vazio" | "malformado" };

/** Mesmos códigos de `/entrar` (`pedirEntrada`): vazio e malformado; o e-mail volta normalizado. */
export function lerEmailDoCadastro(bruto: unknown): EmailDoCadastro {
  const digitado = typeof bruto === "string" ? bruto.trim() : "";
  if (digitado === "") return { ok: false, erro: "vazio" };
  const email = lerEmail(digitado);
  return email ? { ok: true, email } : { ok: false, erro: "malformado" };
}
