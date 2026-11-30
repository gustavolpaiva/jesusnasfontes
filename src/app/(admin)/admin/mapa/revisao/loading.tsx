import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Só o esqueleto (título, indicador e três linhas): a casca vem do layout do grupo.
export default function Carregando() {
  return (
    <div
      className="mx-auto w-full max-w-[var(--largura-ampla)]"
      data-slot="carregando-fila-do-mapa"
    >
      <SkeletonBlock barrasDeCorpo={4} />
    </div>
  );
}
