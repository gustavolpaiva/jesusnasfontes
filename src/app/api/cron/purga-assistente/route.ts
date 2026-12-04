import { envCron } from "@/lib/env";
import { executarPurga, fabricarRotaDePurga, portaDoBanco } from "@/modules/assistente/purga";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// O cron diário da retenção do dado pessoal do assistente (plano 04-21b, ASST-14, AD-16). Só GET (os outros métodos o Next recusa
// com 405) e só com `Authorization: Bearer <CRON_SECRET>`; sem o segredo configurado a rota fecha (503). A lógica e os testes estão
// em `modules/assistente/purga.ts`: um arquivo de rota só pode exportar manipuladores e configuração.
export const GET = fabricarRotaDePurga({
  lerSegredo: () => envCron().CRON_SECRET,
  executar: () => executarPurga(portaDoBanco()),
});
