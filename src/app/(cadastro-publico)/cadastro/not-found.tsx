import Link from "next/link";

// O 404 do `/cadastro` fechado (ABRE-01). O 404 raiz (`src/app/not-found.tsx`) monta o próprio AppShell porque fica fora dos grupos; aqui o
// layout `(publico)` já o monta, e usar o raiz DUPLICARIA a casca, o que diferenciaria o cadastro fechado de um endereço inexistente. Este
// arquivo repete SÓ o miolo do raiz: mudou o texto lá, mude aqui (o e2e do 06-36 compara os dois).
export default function CadastroNaoEncontrado() {
  return (
    <div className="coluna-leitura flex flex-col items-start gap-6">
      <h1 className="text-display">Página não encontrada</h1>
      <p className="text-leitura">Este endereço não existe ou mudou.</p>
      <Link
        href="/trilhas"
        className="text-ui inline-flex min-h-12 w-full items-center justify-center rounded-sm border border-rubric bg-rubric px-6 font-semibold text-rubric-ink no-underline transition-colors duration-150 hover:border-rubric-hover hover:bg-rubric-hover sm:w-auto"
      >
        Ir para as Trilhas
      </Link>
    </div>
  );
}
