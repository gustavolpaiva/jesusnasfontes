"use client";

// Carregamento sob demanda do desenho (plano 03-43; MAPA-07, D-22; 03-UI-SPEC §6, estado 1):
// `dynamic(..., { ssr: false })` importa o pedaço do Sigma só quando alguém pede "Ver desenho";
// nenhum byte dele vai no pacote de quem fica na lista. Este arquivo vive no cliente (Pitfall 7:
// `ssr: false` não vale em Server Component) e só importa o TIPO das props do desenho, que o
// compilador apaga; quem importa `sigma` e `graphology` continua sendo `mapa-canvas.tsx`, só.
//
// Falha do `import()` (rede, erro de importação) vira `aoFalhar("falha-de-carga")`, nunca tela
// vazia. O `dynamic` guarda a promessa rejeitada para sempre, então a falha não rejeita: o
// carregador resolve para `TentarCarregarDeNovo`, que importa o desenho de novo ao montar. Assim
// o "Tentar de novo" da tela remonta este componente e o `import()` é de fato refeito.

import dynamic from "next/dynamic";
import { type ComponentType, useEffect, useRef, useState } from "react";
import { SkeletonBlock } from "@/components/estado/skeleton-block";
import type { MapaCanvasProps } from "@/components/mapa/mapa-canvas";
import { CLASSE_DO_QUADRO_DO_DESENHO } from "@/modules/mapa/dados-do-desenho";
import { DESENHO } from "@/modules/mapa/textos";

/** O quadro na altura final, com três barras e o texto visível; a página não salta ao abrir. */
function QuadroCarregando() {
  return (
    <div
      aria-busy="true"
      className={`flex flex-col justify-center gap-4 p-6 ${CLASSE_DO_QUADRO_DO_DESENHO}`}
    >
      <SkeletonBlock barrasDeCorpo={2} rotulo="" />
      <p className="text-ui text-ink-muted">{DESENHO.carregando}</p>
    </div>
  );
}

/** Importa o desenho ao montar; se falhar de novo, devolve a queda para a lista. */
function TentarCarregarDeNovo(props: MapaCanvasProps) {
  const [Desenho, setDesenho] = useState<ComponentType<MapaCanvasProps> | null>(null);
  const aoFalhar = useRef(props.aoFalhar);
  useEffect(() => {
    aoFalhar.current = props.aoFalhar;
  });
  useEffect(() => {
    let vivo = true;
    import("./mapa-canvas")
      .then((modulo) => {
        if (vivo) setDesenho(() => modulo.MapaCanvas);
      })
      .catch(() => {
        if (vivo) aoFalhar.current("falha-de-carga");
      });
    return () => {
      vivo = false;
    };
  }, []);
  return Desenho ? <Desenho {...props} /> : <QuadroCarregando />;
}

export const CarregarDesenho = dynamic<MapaCanvasProps>(
  () =>
    import("./mapa-canvas").then((modulo) => modulo.MapaCanvas).catch(() => TentarCarregarDeNovo),
  { ssr: false, loading: QuadroCarregando },
);
