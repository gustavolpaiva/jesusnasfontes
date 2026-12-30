"use client";

import { Button } from "@/components/ui/button";
import { PAGINA_DO_TEMA } from "@/modules/temas/textos";

export default function ErroDoTema({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="coluna-leitura flex flex-col items-start gap-4">
      <h1 className="text-heading">{PAGINA_DO_TEMA.erro}</h1>
      <Button onClick={reset}>{PAGINA_DO_TEMA.tentarDeNovo}</Button>
    </div>
  );
}
