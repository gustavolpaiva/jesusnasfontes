// "Entrou como …" no Menu: a pessoa vê com QUAL conta está dentro e com qual papel (demanda 30830d96). Só o e-mail e o papel
// da própria sessão, só na casca de quem está autenticado; nunca em página pública, URL ou log.

export type PapelDaConta = "estudante" | "admin";

const NOME_DO_PAPEL: Record<PapelDaConta, string> = { estudante: "Estudante", admin: "Admin" };

export function ContaDoMenu({ rotulo, papel }: { rotulo: string; papel: PapelDaConta }) {
  return (
    // Token do sistema para "estado" (text-meta, 15 px), não tamanho avulso. Fica no topo da área que rola: a folha rola, com a
    // pista de rolagem, e o rodapé fixo segue só com Sair.
    <div data-slot="menu-conta" className="text-meta flex flex-col gap-1 px-2 text-ink-muted">
      <p>
        Entrou como{" "}
        {/* Endereço longo quebra em qualquer ponto (320 px): cortar esconderia qual conta é. */}
        <span
          data-testid="menu-conta-rotulo"
          className="font-medium text-foreground [overflow-wrap:anywhere]"
        >
          {rotulo}
        </span>
      </p>
      <p>
        Papel:{" "}
        <span data-testid="menu-conta-papel" className="font-medium text-foreground">
          {NOME_DO_PAPEL[papel]}
        </span>
      </p>
    </div>
  );
}
