import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Carregando "Minhas propostas": título e três itens, altura reservada. A casca vem do layout do grupo.
export default function Carregando() {
  return (
    <div className="coluna-leitura">
      <SkeletonBlock barrasDeCorpo={3} rotulo="Carregando suas propostas…" />
    </div>
  );
}
