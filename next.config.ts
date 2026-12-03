import type { NextConfig } from "next";

const emProducao = process.env.NODE_ENV === "production";

const config: NextConfig = {
  // Desligado na Fase 1: com cacheComponents o Next mantém rotas antigas montadas e oculta
  // efeitos, o que mudaria o comportamento do autosave e do áudio.
  cacheComponents: false,
  // Cada execução de teste usa o seu diretório de build para não colidir com outra.
  distDir: process.env.NEXT_DIST_DIR ?? ".next",
  // O e2e dá a cada execução o seu arquivo de configuração do TypeScript: o `next dev` o reescreve, e o tsconfig.json
  // compartilhado fica intacto (scripts/dev/e2e.ts).
  typescript: { tsconfigPath: process.env.NEXT_TSCONFIG ?? "tsconfig.json" },
  poweredByHeader: false,
  // O `next dev` imprime cada chamada de Server Action COM os argumentos (`ƒ salvarAnotacao({"corpo": ...})`):
  // o texto de uma Anotação, de uma Anotação da Sessão e o termo da busca iriam ao registro do servidor. Achado
  // pelo teste do marcador (plano 01-18, PRIV-04). Desligado para todos; em produção esse registro não existe.
  logging: { serverFunctions: false },
  // O `next dev` gravaria um AGENTS.md na raiz; esse caminho é proibido no repositório público.
  agentRules: false,
  // O texto da carta de neutralidade é um arquivo lido do disco pelo servidor (`fs`): sem isto o rastreamento do build
  // não o enxerga e a função da Vercel iria sem ele. Vale para a rota da carta e para as duas telas que decidem se o
  // link existe. O arquivo só existe depois que o dono o publica; o padrão sem arquivo não casa nada e não é erro.
  outputFileTracingIncludes: {
    "/acervo": ["./content/acervo/carta-de-neutralidade.md"],
    "/acervo/[slug]": ["./content/acervo/carta-de-neutralidade.md"],
    "/acervo/carta-de-neutralidade": ["./content/acervo/carta-de-neutralidade.md"],
    // A fila de revisão do Mapa (plano 03-70, pendência 03-46/03-47) lê dois arquivos de `data/mapa-ia` do disco pelo
    // servidor: o vocabulário fechado de Temas da correção (item-da-fila.tsx) e a precisão medida do plano 23
    // (consultas-revisao.ts, D-15). Sem a entrada, o arquivo no lambda da Vercel depende do rastreamento bruto do
    // acesso dinâmico (o aviso do build), e a correção mostra "Nenhum Tema encontrado" com a precisão sumindo.
    "/admin/mapa/revisao": [
      "./data/mapa-ia/temas-vocabulario.yaml",
      "./data/mapa-ia/precisao-temas.json",
    ],
    // O Assistente (plano 04-13a, ASST-01, D-29) lê o glossário pt para en do disco pelo servidor, a partir de `process.cwd()`
    // (`glossario-do-app.ts`): é o mesmo caso da lição do plano 03-46. Sem a entrada o rastreamento do build não o enxerga, a
    // função da Vercel vai sem o arquivo, a leitura falha e a expansão segue SEM os termos ingleses (recuperação mais pobre, sem erro
    // visível). A entrada vale para a rota da página do Assistente; a Server Action roda dentro dela.
    "/assistente": ["./data/mapa-ia/glossario-pt-en.yaml"],
  },
  async headers() {
    const cabecalhos = [
      // `same-origin`, não `no-referrer`: nenhum Referer sai do site (nem o endereço com o token do link de entrada),
      // mas o POST de um formulário enviado ANTES da hidratação leva a origem verdadeira. Com `no-referrer` o
      // navegador manda `Origin: null` nesse POST e o Next recusa a Server Action ("Invalid Server Actions request"):
      // a pessoa que toca em "Entrar" antes de a página ficar pronta não entrava (plano 02-24).
      { key: "Referrer-Policy", value: "same-origin" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    ];
    if (emProducao) {
      cabecalhos.push({
        key: "Strict-Transport-Security",
        value: "max-age=63072000; includeSubDomains",
      });
    }
    // Páginas de uma pessoa só (posição de leitura): nunca em cache de CDN nem de navegador.
    const semCache = { key: "Cache-Control", value: "no-store" };
    return [
      { source: "/:path*", headers: cabecalhos },
      { source: "/trilhas", headers: [semCache] },
      // O Caderno traz o texto das Anotações: nunca em cache de CDN nem de navegador.
      { source: "/caderno", headers: [semCache] },
      { source: "/estudos/:slug", headers: [semCache] },
    ];
  },
};

export default config;
