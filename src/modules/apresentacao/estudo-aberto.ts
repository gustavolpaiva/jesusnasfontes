import "server-only";
import { unstable_cache } from "next/cache";
import { type EstudoCompleto, lerEstudoPorSlug } from "@/modules/conteudo/estudo";
import { SLUG_DO_ESTUDO_ABERTO } from "./textos";

/** Por quanto tempo as páginas públicas reutilizam a leitura do Estudo aberto, em segundos. */
export const VALIDADE_DO_ESTUDO_ABERTO_S = 300;

/**
 * O Estudo aberto, para as páginas SEM sessão (`/` e `/estudo-aberto`). A leitura custa uma transação com várias
 * consultas, e estas páginas qualquer um (ou qualquer robô) abre quantas vezes quiser: sem isto, um laço de pedidos
 * anônimos ocuparia as conexões que a entrada também usa (achado da revisão de segurança, 29/12/2026). O conteúdo é o
 * mesmo para todo visitante, então a leitura é guardada por cinco minutos no servidor.
 *
 * Consequência aceita: uma Citação aprovada ou retirada pelo Admin leva até cinco minutos para aparecer nas páginas
 * públicas. Quem tem conta lê o Estudo em `/estudos/{slug}`, que não passa por aqui e nunca é guardado. Falha de banco
 * não é guardada (o erro sobe); Estudo ausente é, pelo mesmo prazo.
 */
export const lerEstudoAberto: () => Promise<EstudoCompleto | null> = unstable_cache(
  () => lerEstudoPorSlug(SLUG_DO_ESTUDO_ABERTO),
  ["estudo-aberto", SLUG_DO_ESTUDO_ABERTO],
  { revalidate: VALIDADE_DO_ESTUDO_ABERTO_S },
);
