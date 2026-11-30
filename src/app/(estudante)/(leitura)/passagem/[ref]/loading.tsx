import { SkeletonBlock } from "@/components/estado/skeleton-block";

// Carregando a Passagem: o título, três barras de texto e o painel (UI-SPEC tela 4). A casca vem do layout do grupo.
export default function Carregando() {
  return (
    <div className="coluna-leitura flex flex-col gap-8">
      <SkeletonBlock barrasDeCorpo={3} rotulo="Carregando a Passagem…" />
      <SkeletonBlock barrasDeCorpo={3} rotulo="Carregando as ligações…" />
    </div>
  );
}
