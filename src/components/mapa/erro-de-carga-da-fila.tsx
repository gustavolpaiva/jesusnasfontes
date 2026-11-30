import Link from "next/link";
import { StatusMessage } from "@/components/estado/status-message";
import { Button } from "@/components/ui/button";
import { semPalavraDeAbertura } from "@/modules/mapa/erros-da-revisao";
import { FILA } from "@/modules/mapa/textos";

/**
 * O erro de carga da fila (UI-SPEC tela 7, estado "erro"): o `StatusMessage` já escreve "Erro." pelo tipo, então a frase do contrato
 * entra sem a palavra de abertura (senão ela sairia duas vezes). `href` é a própria fila, com os mesmos filtros.
 */
export function ErroDeCargaDaFila({ href }: { href: string }) {
  return (
    <StatusMessage
      tipo="erro"
      acao={
        <Button asChild variant="secondary">
          <Link href={href}>Tentar de novo</Link>
        </Button>
      }
    >
      {semPalavraDeAbertura(FILA.erroDeCarga)}
    </StatusMessage>
  );
}
