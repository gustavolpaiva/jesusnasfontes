import Link from "next/link";
import { Button } from "@/components/ui/button";
import { exigirSessao, sair } from "@/modules/identidade/sessao";
import {
  BlocosExportarEApagar,
  CLASSE_DO_BLOCO,
  CLASSE_DO_TITULO,
} from "@/modules/privacidade/blocos-exportar-e-apagar";
import { ultimoAceite } from "@/modules/privacidade/consentimento";
import { dataLonga } from "@/modules/privacidade/sessao-recente";
import { ENTRADAS } from "@/modules/propostas-de-fonte/textos";
import { CreditosDaConta } from "./creditos-da-conta";

// Conta: dados, exportar, apagar e sair (PRIV-03, ANOT-05). Depende da sessão: nunca gerada no build.
export const dynamic = "force-dynamic";

export const metadata = { title: "Conta" };

const bloco = CLASSE_DO_BLOCO;
const titulo = CLASSE_DO_TITULO;

export default async function PaginaConta({
  searchParams,
}: {
  searchParams: Promise<{ creditos?: string | string[] }>;
}) {
  const { usuario, sessao } = await exigirSessao();
  const { creditos } = await searchParams;
  const cursorDosCreditos = typeof creditos === "string" ? creditos : null;
  const aceite = await ultimoAceite(usuario.id);
  return (
    <div className="coluna-leitura flex flex-col gap-6">
      <h1 className="text-display">Conta</h1>
      <div className="flex flex-col">
        <section aria-labelledby="conta-dados" className={bloco}>
          <h2 id="conta-dados" className={titulo}>
            Dados da conta
          </h2>
          <p className="text-leitura hyphens-none [overflow-wrap:anywhere]">
            <span className="text-ink-muted">E-mail: </span>
            <span data-testid="conta-email">{usuario.email}</span>
          </p>
          {aceite ? (
            <p className="text-leitura">
              Aviso de privacidade aceito: versão {aceite.versao}, em {dataLonga(aceite.aceitoEm)}.
            </p>
          ) : null}
          <Link href="/privacidade" className="text-ui inline-flex min-h-11 items-center underline">
            Ler o aviso
          </Link>
        </section>
        {/* Entrada da Fase 5 (plano 05-27; PROP-05; AD5-09): link no molde das outras seções, sem item de
            navegação. O nome da seção vem do UI-SPEC da fase; o texto do link, das constantes de ENTRADAS. */}
        <section aria-labelledby="conta-propostas" className={bloco}>
          <h2 id="conta-propostas" className={titulo}>
            Propostas de fonte
          </h2>
          <Link
            href="/acervo/propostas"
            className="text-ui inline-flex min-h-11 items-center underline"
          >
            {ENTRADAS.minhasPropostas}
          </Link>
        </section>
        {/* Crédito opcional a quem propôs a Fonte (migração 0065): só aparece quando a pessoa pediu crédito em alguma Proposta. */}
        <CreditosDaConta estudanteId={usuario.id} cursor={cursorDosCreditos} />
        {/* Entrada da Fase 6 (plano 06-24; RET-01, RET-06; AD6-21): a seção "Retornos" no molde da seção das
            Propostas, sem item de navegação. Nome da seção e textos dos links fixados pelo UI-SPEC 06 (não há
            constantes de entrada em textos.ts do retorno: o módulo é território de outros planos). */}
        <section aria-labelledby="conta-retornos" className={bloco}>
          <h2 id="conta-retornos" className={titulo}>
            Retornos
          </h2>
          <ul className="flex flex-col gap-1">
            <li>
              <Link
                href="/retornos/enviar"
                className="text-ui inline-flex min-h-11 items-center underline"
              >
                Enviar um retorno
              </Link>
            </li>
            <li>
              <Link
                href="/retornos"
                className="text-ui inline-flex min-h-11 items-center underline"
              >
                Meus retornos
              </Link>
            </li>
          </ul>
        </section>
        <BlocosExportarEApagar
          estudanteId={usuario.id}
          email={usuario.email}
          sessaoCriadaEm={sessao.criadaEm}
        />
        <section aria-labelledby="conta-sair" className={bloco}>
          <h2 id="conta-sair" className={titulo}>
            Sair
          </h2>
          <form action={sair}>
            <Button type="submit" variant="secondary">
              Sair deste aparelho
            </Button>
          </form>
        </section>
      </div>
    </div>
  );
}
