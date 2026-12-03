import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type ComandoDocker, garantirConteiner } from "../../support/banco-local";

// Reproduz a corrida do achado da revisão: duas execuções encontram o postgres:17 ocioso, ambas
// passam da checagem, e a segunda dá `docker rm -f` no contêiner NOVO que a primeira acabou de criar.

const NOME = "jnf-pg17";
const IMAGEM_NOVA = "pgvector/pgvector:pg17";
const IMAGEM_ANTIGA = "postgres:17";

type EstadoSimulado = { id: string; imagem: string; rodando: boolean; conexoes: number };

function erroSemConteiner(): Error {
  const erro = new Error("Error: No such container");
  return erro;
}

function dockerSimulado(inicial: EstadoSimulado) {
  let atual: EstadoSimulado | null = { ...inicial };
  const idsRemovidos: string[] = [];
  const idsCriados: string[] = [];
  let proximos = 0;

  const docker: ComandoDocker = (...args: string[]) => {
    if (args[0] === "inspect" && args[1] === "-f") {
      if (!atual) throw erroSemConteiner();
      if (args[2] === "{{.State.Running}}") return atual.rodando ? "true\n" : "false\n";
      if (args[2] === "{{.Config.Image}}") return `${atual.imagem}\n`;
      if (args[2] === "{{.Id}}") return `${atual.id}\n`;
    }
    if (args[0] === "exec" && args[2] === "psql") {
      if (!atual) throw erroSemConteiner();
      return `${atual.conexoes}\n`;
    }
    if (args[0] === "rm" && args[1] === "-f") {
      const alvo = args[2];
      if (!atual || (alvo !== NOME && alvo !== atual.id)) throw erroSemConteiner();
      idsRemovidos.push(atual.id);
      atual = null;
      return "";
    }
    if (args[0] === "run") {
      const imagem = args[args.length - 1] ?? IMAGEM_NOVA;
      proximos += 1;
      atual = {
        id: `novo-${proximos}`,
        imagem,
        rodando: true,
        conexoes: 0,
      };
      idsCriados.push(atual.id);
      return `${atual.id}\n`;
    }
    if (args[0] === "start") {
      if (!atual) throw erroSemConteiner();
      atual.rodando = true;
      return atual.id;
    }
    throw new Error(`comando docker inesperado: ${args.join(" ")}`);
  };

  return {
    docker,
    idsRemovidos,
    idsCriados,
    atual: () => atual,
  };
}

describe("troca do contêiner de teste (corrida do docker rm -f)", () => {
  it("duas execuções ociosas não removem o contêiner que a outra acaba de criar", async () => {
    const idAntigo = "antigo-postgres17";
    const sim = dockerSimulado({
      id: idAntigo,
      imagem: IMAGEM_ANTIGA,
      rodando: true,
      conexoes: 0,
    });
    const dirTrava = join(tmpdir(), `jnf-pg17-troca-teste-${process.pid}-${Date.now()}`);
    const opcoes = {
      docker: sim.docker,
      aguardarPronto: async () => {},
      diretorioDaTrava: dirTrava,
    };

    try {
      await Promise.all([garantirConteiner(opcoes), garantirConteiner(opcoes)]);
    } finally {
      await rm(dirTrava, { recursive: true, force: true });
    }

    expect(sim.idsRemovidos).toEqual([idAntigo]);
    expect(sim.idsCriados).toEqual(["novo-1"]);
    expect(sim.atual()?.id).toBe("novo-1");
    expect(sim.atual()?.imagem).toBe(IMAGEM_NOVA);
  });
});
