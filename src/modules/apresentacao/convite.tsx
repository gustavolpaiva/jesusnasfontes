import Link from "next/link";
import { Button } from "@/components/ui/button";
import { CONVITE } from "./textos";

/**
 * O convite do fim das páginas públicas. Com o cadastro aberto, leva a `/cadastro` e diz que a conta nova fica em análise;
 * fechado, não oferece um link para um 404: diz que a entrada é por convite. `aberto` vem de UMA leitura da chave por
 * requisição, feita por quem monta a página (a leitura falha fechada).
 */
export function Convite({ aberto }: { aberto: boolean }) {
  return (
    <div data-slot="convite-da-apresentacao" className="flex flex-col items-start gap-4">
      <p className="text-leitura">{aberto ? CONVITE.aberto.texto : CONVITE.fechado.texto}</p>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {aberto ? (
          <Button asChild variant="primary">
            <Link href="/cadastro">{CONVITE.aberto.acao}</Link>
          </Button>
        ) : null}
        <Button asChild variant="secondary">
          <Link href="/entrar">{CONVITE.entrar}</Link>
        </Button>
      </div>
    </div>
  );
}
