// O identificador de um provedor/motor do Assistente: UMA definição para o livro de cota, o disjuntor, o roteador e a leitura de
// `ASSISTENTE_MOTORES`, a mesma da restrição `assistente_provedor_id_valido` do banco (migração 0044). Quando cada módulo tinha a sua,
// um id aceito na configuração (`motor_a`) era recusado pelo roteador na primeira chamada (revisão cruzada da Fase 3, plano 03-69).
import { z } from "zod";

export const ID_DE_PROVEDOR = /^[a-z0-9-]{1,80}$/;

export const idDeProvedor = () => z.string().regex(ID_DE_PROVEDOR);
