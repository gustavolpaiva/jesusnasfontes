import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Só o esqueleto (título e quatro linhas): a casca vem do layout do grupo.
export default function Carregando() {
  return (
    <div
      className="mx-auto w-full max-w-[var(--largura-ampla)]"
      data-slot="carregando-painel-do-admin"
    >
      <SkeletonBlock barrasDeCorpo={4} />
    </div>
  );
}
