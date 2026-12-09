import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Só o esqueleto: a casca vem do layout do grupo. Sem dado da fila (o e-mail nunca passa por aqui).
export default function Carregando() {
  return (
    <div className="mx-auto w-full max-w-[var(--largura-ampla)]" data-slot="carregando-cadastros">
      <SkeletonBlock rotulo="Carregando os cadastros…" />
    </div>
  );
}
