import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type ComandoDocker, garantirConteiner } from "../../support/banco-local";

// Contêiner alheio (postgres:17, sem o rótulo desta execução) nunca é removido: a imagem
// divergente recusa com o comando de recriar à mão. Só o contêiner que esta execução criou
// (rótulo) pode levar `docker rm -f`.

const NOME = "jnf-pg17";
const IMAGEM_NOVA = "pgvector/pgvector:pg17";
const IMAGEM_ANTIGA = "postgres:17";
const FORMATO_ROTULO = '{{index .Config.Labels "jnf.banco-local"}}';

type EstadoSimulado = {
  id: string;
  imagem: string;
  rodando: boolean;
  conexoes: number;
  rotulo?: string | null;
};

function erroSemConteiner(): Error {
  const erro = new Error("Error: No such container");
  return erro;
}

function dockerSimulado(inicial: EstadoSimulado | null) {
  let atual: EstadoSimulado | null = inicial ? { ...inicial } : null;
  const idsRemovidos: string[] = [];
  const idsCriados: string[] = [];
  let proximos = 0;

  const docker: ComandoDocker = (...args: string[]) => {
    if (args[0] === "inspect" && args[1] === "-f") {
      if (!atual) throw erroSemConteiner();
      if (args[2] === "{{.State.Running}}") return atual.rodando ? "true\n" : "false\n";
      if (args[2] === "{{.Config.Image}}") return `${atual.imagem}\n`;
      if (args[2] === "{{.Id}}") return `${atual.id}\n`;
      if (args[2] === FORMATO_ROTULO) return `${atual.rotulo ?? ""}\n`;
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
      let rotulo: string | null = null;
      const i = args.indexOf("--label");
      const texto = i >= 0 ? args[i + 1] : undefined;
      if (texto !== undefined) {
        const eq = texto.indexOf("=");
        if (eq >= 0) rotulo = texto.slice(eq + 1);
      }
      proximos += 1;
      atual = {
        id: `novo-${proximos}`,
        imagem,
        rodando: true,
        conexoes: 0,
        rotulo,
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
    mutarImagem(imagem: string) {
      if (atual) atual.imagem = imagem;
    },
  };
}

describe("troca do contêiner de teste (corrida do docker rm -f)", () => {
  it("contêiner alheio ocioso não é removido", async () => {
    const idAlheio = "alheio-postgres17";
    const sim = dockerSimulado({
      id: idAlheio,
      imagem: IMAGEM_ANTIGA,
      rodando: true,
      conexoes: 0,
    });
    const dirTrava = join(tmpdir(), `jnf-pg17-troca-teste-${process.pid}-${Date.now()}-alheio`);
    const opcoes = {
      docker: sim.docker,
      aguardarPronto: async () => {},
      diretorioDaTrava: dirTrava,
    };

    try {
      await expect(garantirConteiner(opcoes)).rejects.toThrow(/docker rm -f jnf-pg17/);
    } finally {
      await rm(dirTrava, { recursive: true, force: true });
    }

    expect(sim.idsRemovidos).toEqual([]);
    expect(sim.idsCriados).toEqual([]);
    expect(sim.atual()?.id).toBe(idAlheio);
    expect(sim.atual()?.imagem).toBe(IMAGEM_ANTIGA);
  });

  it("duas execuções no contêiner alheio ocioso não dão rm -f", async () => {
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

    let resultados: PromiseSettledResult<void>[] = [];
    try {
      resultados = await Promise.allSettled([garantirConteiner(opcoes), garantirConteiner(opcoes)]);
    } finally {
      await rm(dirTrava, { recursive: true, force: true });
    }

    expect(resultados.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(sim.idsRemovidos).toEqual([]);
    expect(sim.idsCriados).toEqual([]);
    expect(sim.atual()?.id).toBe(idAntigo);
  });

  it("só remove o contêiner que esta execução criou", async () => {
    const sim = dockerSimulado(null);
    const dirTrava = join(tmpdir(), `jnf-pg17-troca-teste-${process.pid}-${Date.now()}-nosso`);
    const opcoes = {
      docker: sim.docker,
      aguardarPronto: async () => {},
      diretorioDaTrava: dirTrava,
    };

    try {
      await garantirConteiner(opcoes);
      const idNosso = sim.atual()?.id;
      expect(idNosso).toBe("novo-1");
      sim.mutarImagem(IMAGEM_ANTIGA);
      await garantirConteiner(opcoes);
      expect(sim.idsRemovidos).toEqual([idNosso]);
      expect(sim.idsCriados).toEqual(["novo-1", "novo-2"]);
      expect(sim.atual()?.id).toBe("novo-2");
      expect(sim.atual()?.imagem).toBe(IMAGEM_NOVA);
    } finally {
      await rm(dirTrava, { recursive: true, force: true });
    }
  });
});
