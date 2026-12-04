import { sql } from "drizzle-orm";
import { comEstudante } from "@/db/com-estudante";
import { exigirConta } from "./conta-existente";
import {
  HASH_DO_CONSENTIMENTO,
  TEXTO_DE_CONSENTIMENTO_PROVISORIO,
  VERSAO_DO_CONSENTIMENTO,
} from "./texto-de-consentimento";

// Consentimento próprio do Assistente (plano 04-22, ASST-15, AD-09; T-04-59): o aceite do texto do Assistente fica em
// `privado.assistente_consentimento`, por VERSÃO e por HASH do texto exato mostrado, sem subir a versão global do aviso da plataforma.
// Leitura e gravação só por `comEstudante` (a RLS forçada é a defesa; o filtro explícito por Estudante é um cinto). O banco não tem
// `update` nem `delete` do aplicativo nesta tabela (0048): aceite gravado não se edita.
//
// "Vigente" quer dizer: existe linha deste Estudante com a versão ATUAL E o hash do texto ATUAL. Versão antiga não vale; a mesma versão
// com outro hash (o texto mudou sem a versão subir) também não vale, e o teste de `texto-de-consentimento` prende o hash para que isso
// nunca passe sem a versão subir. Quem chama decide a ordem em relação à crise: o orquestrador consulta isto DEPOIS da crise.
//
// Este arquivo NÃO é de Server Actions: recebe o id do Estudante e não pode ser chamável pelo navegador. A tela de aceite e a ação que
// chama `registrarConsentimento` são do plano 04-27.

type Porta = typeof comEstudante;

/** A versão e o hash do texto que vale agora. Os testes trocam; o código da aplicação usa o padrão. */
export type ConsentimentoAtual = { versao: string; hash: string };

/** O texto atual do aviso do Assistente com a versão e o hash que se gravam junto do aceite (uma só fonte: `texto-de-consentimento`). */
export function textoEHashDoConsentimento(): ConsentimentoAtual & { texto: string } {
  return {
    versao: VERSAO_DO_CONSENTIMENTO,
    texto: TEXTO_DE_CONSENTIMENTO_PROVISORIO,
    hash: HASH_DO_CONSENTIMENTO,
  };
}

function atualPadrao(): ConsentimentoAtual {
  return { versao: VERSAO_DO_CONSENTIMENTO, hash: HASH_DO_CONSENTIMENTO };
}

/** Existe aceite deste Estudante da versão E do hash atuais? Outro Estudante, versão antiga ou hash diferente: `false`. */
export async function consentimentoVigente(
  estudanteId: string,
  atual: ConsentimentoAtual = atualPadrao(),
  porta: Porta = comEstudante,
): Promise<boolean> {
  const r = await porta(estudanteId, (tx) =>
    tx.execute<{ vigente: boolean }>(sql`
      select exists (
        select 1 from privado.assistente_consentimento
         where estudante_id = ${estudanteId}::uuid
           and versao = ${atual.versao}
           and texto_hash = ${atual.hash}
      ) as vigente`),
  );
  return r.rows[0]?.vigente === true;
}

/** Grava o aceite da versão e do hash atuais. Repetir (duas abas, duplo toque) não duplica, não falha e não muda a data. */
export async function registrarConsentimento(
  estudanteId: string,
  atual: ConsentimentoAtual = atualPadrao(),
  porta: Porta = comEstudante,
): Promise<void> {
  await porta(estudanteId, async (tx) => {
    // A trava da remoção da conta primeiro; conta removida lança `ErroDeContaInexistente` (texto fixo, sem o id) e nada é gravado.
    await exigirConta(tx, estudanteId);
    await tx.execute(sql`
      insert into privado.assistente_consentimento (estudante_id, versao, texto_hash)
      values (${estudanteId}::uuid, ${atual.versao}, ${atual.hash})
      on conflict do nothing`);
  });
}
