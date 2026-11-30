import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Carregando a busca do Mapa: título, campo e três linhas. A casca vem do layout do grupo.
export default function Carregando() {
  return (
    <div className="coluna-leitura">
      <SkeletonBlock barrasDeCorpo={3} rotulo="Carregando o Mapa…" />
    </div>
  );
}
