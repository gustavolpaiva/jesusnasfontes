import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Carregando o histórico: título e linhas da lista. A casca vem do layout do grupo; `aria-busy` está no bloco.
export default function Carregando() {
  return (
    <div className="coluna-leitura">
      <SkeletonBlock barrasDeCorpo={4} rotulo="Carregando o histórico…" />
    </div>
  );
}
