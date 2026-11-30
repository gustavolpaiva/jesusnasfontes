import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Carregando o entorno do nó: o nome e a lista (UI-SPEC tela 5). A casca vem do layout do grupo.
export default function Carregando() {
  return (
    <div className="mx-auto flex w-full max-w-[var(--largura-ampla)] flex-col gap-8">
      <SkeletonBlock barrasDeCorpo={1} rotulo="Carregando o nó…" />
      <SkeletonBlock barrasDeCorpo={3} rotulo="Carregando as ligações…" />
    </div>
  );
}
