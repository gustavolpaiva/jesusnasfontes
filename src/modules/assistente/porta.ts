// Porta de provedor do Assistente (T3.1, ASST-11, D-24, D-37). Só tipos: nenhuma rota importa este módulo
// (D-01) e nada aqui lê o ambiente. O papel `developer` é do OpenAI e não existe na porta.

export type PapelDaMensagem = "system" | "user" | "assistant";

export type PedidoGerar = {
  mensagens: readonly { papel: PapelDaMensagem; conteudo: string }[];
  maxTokens: number;
  temperatura: number;
  semente?: number;
  sinal: AbortSignal;
};

// Nunca inventa: sem `usage` no retorno do provedor, a origem é "estimado" e fica marcada.
export type UsoRelatado = {
  entrada: number | null;
  saida: number | null;
  total: number | null;
  origem: "provedor" | "estimado";
  /**
   * O gasto do pedido na UNIDADE do livro de cota (neurons), já convertido pelo adaptador que conhece o modelo (04-38, Codex ALTA):
   * `entrada`, `saida` e `total` são TOKENS e nunca entram no livro. Um número: é o que o roteador concilia. `null`: o adaptador não
   * consegue converter (uso parcial, modelo sem preço) e a reserva fica como está. Ausente: porta que já relata em unidades (portas
   * de teste e a de embeddings guardada), e então `total` vale como unidade.
   */
  unidades?: number | null;
};

export type ClasseDeErro =
  | "autenticacao" // 401/403 ou chave ausente: não tenta o mesmo de novo
  | "limite_de_taxa" // 429: respeita `retryAposMs`
  | "cota_esgotada" // reservada ao livro de cota local (plano 56): nunca sai deste adaptador
  | "indisponivel" // 5xx ou falha de rede
  | "timeout" // AbortSignal.timeout
  | "modelo_aposentado" // 404/410
  | "pedido_invalido" // 400/422 e demais 4xx, ou pedido/configuração malformados: erro nosso
  | "resposta_invalida"; // corpo sem choices[0].message.content

// O erro carrega só a classe e números: nunca texto do provedor, do pedido nem da chave.
export type ErroDaPorta = { classe: ClasseDeErro; http?: number; retryAposMs?: number };

export type Resultado<T> = { ok: true; valor: T } | { ok: false; erro: ErroDaPorta };

export type RespostaGerada = {
  texto: string;
  fim: "stop" | "length" | "outro";
  uso: UsoRelatado;
  modelo: string;
};

export interface PortaDeProvedor {
  readonly id: string;
  gerar(pedido: PedidoGerar): Promise<Resultado<RespostaGerada>>;
}
