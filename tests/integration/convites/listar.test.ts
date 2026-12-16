import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { obterPool } from "@/db/cliente";
import { contarConvitesNucleo, listarConvitesNucleo } from "@/modules/convites/listagem";
import { criarBancoPreparado, removerBancoDeExecucao } from "../../support/banco-local";

// A lista de convites do Admin pagina (16/12/2026): o cadastro aberto cria uma linha de convite por cadastro público, e a tela que
// listava TODAS crescia sem limite (no fim da suíte e2e, 1.871 linhas com dois botões cada: o axe passava de 90 s). Critério escrito
// antes: (a) do mais novo ao mais antigo; (b) seguir as páginas pelo cursor devolve cada convite uma vez só, sem pular nenhum, mesmo
// com vários convites no MESMO instante (o cursor guarda o instante com microssegundos, não o Date do JS); (c) cursor adulterado ou
// vazio de sentido devolve página vazia; (d) a contagem (total e pendentes) é do banco, não da página. Banco descartável só deste arquivo.

let banco: Awaited<ReturnType<typeof criarBancoPreparado>>["banco"];
let dono: pg.Client;
const emNeon = () => inject("alvoBanco") === "neon";
const marca = `listar-${randomBytes(4).toString("hex")}`;

beforeAll(async () => {
  if (emNeon()) return;
  const criado = await criarBancoPreparado();
  banco = criado.banco;
  Object.assign(process.env, criado.env);
  dono = new pg.Client({ connectionString: criado.env.DATABASE_URL_OWNER });
  await dono.connect();
  // 7 convites: 3 no mesmo instante (empate resolvido pelo id), 4 em instantes distintos; 2 revogados, 1 aceito, 4 pendentes.
  const linhas: [string, string, string][] = [
    ["a", "2026-12-01 10:00:00.000001+00", "pendente"],
    ["b", "2026-12-01 10:00:00.000002+00", "aceito"],
    ["c", "2026-12-01 10:00:05.123456+00", "pendente"],
    ["d", "2026-12-01 10:00:05.123456+00", "revogado"],
    ["e", "2026-12-01 10:00:05.123456+00", "pendente"],
    ["f", "2026-12-01 10:00:09+00", "revogado"],
    ["g", "2026-12-01 10:00:10+00", "pendente"],
  ];
  for (const [l, em, estado] of linhas) {
    await dono.query(
      "insert into admin.convite (email_norm, estado, criado_em) values ($1, $2, $3::timestamptz)",
      [`${marca}-${l}@convite.example`, estado, em],
    );
  }
});

afterAll(async () => {
  if (emNeon()) return;
  await dono?.end();
  await obterPool().end();
  await removerBancoDeExecucao(banco.nome);
});

const daMarca = (emails: string[]) => emails.filter((e) => e.startsWith(marca));

describe.skipIf(emNeon())("listar convites por página", () => {
  it("segue o cursor do mais novo ao mais antigo: cada convite uma vez, nenhum pulado, inclusive no empate de instante", async () => {
    const vistos: string[] = [];
    let depois: string | null = null;
    let paginas = 0;
    do {
      const pagina = await listarConvitesNucleo({ depois, porPagina: 2 });
      vistos.push(...pagina.convites.map((c) => c.email));
      depois = pagina.proximo;
      paginas += 1;
      expect(paginas, "o cursor termina").toBeLessThan(50);
    } while (depois !== null);
    const meus = daMarca(vistos);
    expect(new Set(meus).size, "nenhum repetido").toBe(meus.length);
    expect(meus).toHaveLength(7);
    // Mais novo primeiro: g, f, depois o empate c/d/e (por id, ordem estável) e por fim b, a.
    expect(meus.slice(0, 2).map((e) => e.slice(marca.length + 1, marca.length + 2))).toEqual([
      "g",
      "f",
    ]);
    expect(meus.slice(5).map((e) => e.slice(marca.length + 1, marca.length + 2))).toEqual([
      "b",
      "a",
    ]);
  });

  it("a página tem no máximo o tamanho pedido e diz se há mais", async () => {
    const primeira = await listarConvitesNucleo({ depois: null, porPagina: 3 });
    expect(primeira.convites.length).toBeLessThanOrEqual(3);
    expect(primeira.proximo).not.toBeNull();
    const tudo = await listarConvitesNucleo({ depois: null, porPagina: 1000 });
    expect(tudo.proximo).toBeNull();
  });

  it("cursor adulterado devolve página vazia, sem erro", async () => {
    for (const ruim of [
      "xyz",
      "%%%",
      Buffer.from("nao-e-cursor").toString("base64url"),
      "a".repeat(500),
    ]) {
      const p = await listarConvitesNucleo({ depois: ruim, porPagina: 2 });
      expect(p.convites, ruim).toEqual([]);
      expect(p.proximo).toBeNull();
    }
  });

  it("a contagem vem do banco: total e pendentes, independentes da página", async () => {
    const c = await contarConvitesNucleo();
    const tudo = (await listarConvitesNucleo({ depois: null, porPagina: 1000 })).convites;
    expect(c.total).toBe(tudo.length);
    expect(c.pendentes).toBe(tudo.filter((x) => x.estado === "pendente").length);
    expect(c.pendentes).toBeGreaterThanOrEqual(4);
  });
});
