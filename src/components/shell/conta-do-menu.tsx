// "Entrou como …" no Menu: a pessoa vê com QUAL conta está dentro (demanda 30830d96). Só o e-mail da própria
// sessão, só na casca de quem está autenticado; nunca em página pública, URL ou log.

export function ContaDoMenu({ rotulo }: { rotulo: string }) {
  return (
    // Token do sistema para "estado" (text-meta, 15 px), não tamanho avulso. Fica no topo da área que rola: a folha rola, com a
    // pista de rolagem, e o rodapé fixo segue só com Sair.
    <p data-slot="menu-conta" className="text-meta px-2 text-ink-muted">
      Entrou como{" "}
      {/* Endereço longo quebra em qualquer ponto (320 px): cortar esconderia qual conta é. */}
      <span
        data-testid="menu-conta-rotulo"
        className="font-medium text-foreground [overflow-wrap:anywhere]"
      >
        {rotulo}
      </span>
    </p>
  );
}
