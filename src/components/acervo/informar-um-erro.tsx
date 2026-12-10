import Link from "next/link";
import { linkDeInformarErro, type Marca } from "@/modules/retornos/marca";

// O link discreto "Informar um erro" das páginas de leitura (Passagem, ficha/Fonte do Acervo, nó do Mapa): texto sublinhado,
// sem ícone nem cor nova. Leva ao formulário do Retorno já apontando o conteúdo; a rota é montada de partes validadas.
export function InformarUmErro({ marca }: { marca: Marca }) {
  return (
    <Link
      href={linkDeInformarErro(marca)}
      data-slot="informar-um-erro"
      className="text-meta inline-flex min-h-11 w-fit items-center text-ink-muted underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      Informar um erro
    </Link>
  );
}
