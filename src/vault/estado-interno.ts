// Os arquivos de estado de `.brain/`: quem trava cada um, o que fazer quando está inválido e o que
// se perde. Nasceu de um caso real: dois fins de sessão gravaram `estado-hash.json` ao mesmo tempo,
// ele ficou com uma chave a mais no fim, e `catch { return {} }` escondeu isso por um dia.
// A tabela completa, com quem grava cada arquivo, está em docs/estado-interno.md.

import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { readHealth, recordHealth } from "../health.js";
import { gravarJsonAtomico, guardarCopia, lerJson, recuperar, type Leitura, type Raiz } from "./json-interno.js";
import { withLockSync } from "./lock.js";
import { internalDir } from "./paths.js";

/**
 * O que acontece quando o arquivo está inválido:
 * - `parar`: ler lança erro, antes de qualquer efeito. Repetir evento, e-mail ou modelo é pior que atrasar.
 * - `pular`: lê vazio e não grava. O arquivo fica como está, à espera do reparo.
 * - `recomecar`: lê vazio, e a próxima gravação guarda uma cópia e começa de novo.
 * - `cache`: como `recomecar`, mas sem cópia: o conteúdo vem todo de outro lugar.
 * - `avisar`: quem lê segue como se o arquivo não existisse; só aparece o aviso.
 */
export type Politica = "parar" | "pular" | "recomecar" | "cache" | "avisar";

type Arquivo = {
    /** Trava de quem grava. `null`: só um cache sem trava ou o instalador. */
    trava: string | null;
    raiz: Raiz;
    politica: Politica;
    /** O que acontece com o que não puder ser salvo. */
    perda: string;
    /** Um item por arquivo: metade dele não serve, então ou se salva inteiro ou sai da pasta. */
    avulso?: boolean;
};

const ARQUIVOS: Record<string, Arquivo> = {
    "agenda-cache.json": { trava: "agenda-cache", raiz: "objeto", politica: "cache", perda: "nada: a agenda é buscada de novo" },
    "caixa.json": { trava: "caixa", raiz: "objeto", politica: "parar", perda: "itens antigos da caixa podem entrar de novo nas pendências" },
    "config.json": { trava: null, raiz: "objeto", politica: "avisar", perda: "o e-mail dos resumos e a pasta da caixa do celular precisam ser configurados de novo" },
    "envios.json": { trava: "fila-email", raiz: "objeto", politica: "parar", perda: "o teto diário de e-mails recomeça do zero" },
    "estado-carimbo.json": { trava: "estado-registros", raiz: "objeto", politica: "pular", perda: "o projeto sem carimbo só volta a ser atualizado depois de uma sessão nova" },
    "estado-hash.json": { trava: "estado-registros", raiz: "objeto", politica: "pular", perda: "o estado do projeto conta como editado à mão até a próxima sessão dele" },
    "estado-visto.json": { trava: "estado-visto", raiz: "objeto", politica: "recomecar", perda: "o resumo que estava em andamento é refeito" },
    "eventos-criados.json": { trava: "caixa", raiz: "lista", politica: "pular", perda: "os eventos esquecidos não saem mais sozinhos da agenda" },
    "eventos.json": { trava: "caixa", raiz: "objeto", politica: "parar", perda: "perde a ligação com eventos da agenda; pode criar evento repetido" },
    "foco.json": { trava: null, raiz: "objeto", politica: "cache", perda: "nada: o foco é montado de novo" },
    "progresso-visto.json": { trava: "ritual", raiz: "objeto", politica: "recomecar", perda: "a avaliação que estava em andamento é refeita" },
    "progresso.json": { trava: "ritual", raiz: "objeto", politica: "recomecar", perda: "as provas da semana são avaliadas de novo" },
    "reels-decisoes.json": { trava: "reels-propostas", raiz: "objeto", politica: "parar", perda: "Reels já decididos voltam para a fila" },
    "reels.json": { trava: "reels", raiz: "objeto", politica: "parar", perda: "Reels já importados são processados de novo" },
    "revisao.json": { trava: "revisao", raiz: "objeto", politica: "parar", perda: "o log do projeto é revisado de novo desde o começo" },
    "ritual.json": { trava: "ritual", raiz: "objeto", politica: "parar", perda: "avisos do ciclo atual podem sair de novo" },
    "saude.json": { trava: "saude", raiz: "objeto", politica: "recomecar", perda: "cada componente volta a aparecer quando rodar de novo" },
    "sugestoes-pendencia.json": { trava: "sugestoes", raiz: "objeto", politica: "pular", perda: "sugestão de pendência já concluída pode aparecer até ser refeita" },
};

const PASTAS: Record<string, Arquivo> = {
    "fila-email": { trava: "fila-email", raiz: "objeto", politica: "avisar", avulso: true, perda: "este aviso não entra no resumo por e-mail" },
    import: { trava: "importar", raiz: "objeto", politica: "parar", perda: "conversas já importadas passam pela triagem de novo" },
    propostas: { trava: "revisao", raiz: "objeto", politica: "parar", avulso: true, perda: "esta proposta não pode mais virar nota" },
};

const NOME_JSON = /^[^./\\][^/\\]*\.json$/;

/** O registro de um arquivo, pelo nome relativo a `.brain/`. `undefined` se não for conhecido. */
function registroDe(nome: string): Arquivo | undefined {
    if (Object.hasOwn(ARQUIVOS, nome)) {
        return ARQUIVOS[nome];
    }
    const [pasta = "", arquivo = "", ...resto] = nome.split("/");
    return resto.length === 0 && NOME_JSON.test(arquivo) && Object.hasOwn(PASTAS, pasta) ? PASTAS[pasta] : undefined;
}

function exigirRegistro(nome: string): Arquivo {
    const registro = registroDe(nome);
    if (registro === undefined) {
        throw new Error(`"${nome}" não é um arquivo de estado conhecido.`);
    }
    return registro;
}

function lerArquivo(nome: string): Leitura {
    return lerJson(join(internalDir(), nome), registroDe(nome)?.raiz ?? "objeto");
}

// ---------------------------------------------------------------------------
// Leitura e gravação do dia a dia
// ---------------------------------------------------------------------------

/** Lança se algum dos arquivos existir e estiver inválido. Para conferir ANTES de qualquer efeito. */
export function exigirInternoValido(...nomes: string[]): void {
    for (const nome of nomes) {
        const lido = lerArquivo(nome);
        if (lido.tipo === "invalido") {
            conferirInterno();
            throw new Error(`.brain/${nome} está inválido (${lido.erro}); parei antes de alterar qualquer coisa. Veja: brain saude reparar`);
        }
    }
}

/**
 * Conteúdo do arquivo, ou `null` se não existe. Inválido: na política `parar` lança; nas outras
 * devolve `null` e deixa o aviso na Saúde.
 */
export function lerInterno<T>(nome: string): T | null {
    if (exigirRegistro(nome).politica === "parar") {
        exigirInternoValido(nome);
    }
    const lido = lerArquivo(nome);
    if (lido.tipo === "invalido") {
        conferirInterno();
    }
    return lido.tipo === "valido" ? lido.dados as T : null;
}

/**
 * Grava o arquivo inteiro. Se o que está lá é inválido, segue a política: quem leu recebeu "vazio",
 * e gravar por cima apagaria o resto. Devolve `false` se não gravou. Chame com a trava na mão.
 */
export function gravarInterno(nome: string, dados: unknown): boolean {
    const { politica } = exigirRegistro(nome);
    const quebrado = lerArquivo(nome).tipo === "invalido";
    if (quebrado) {
        if (politica === "parar") {
            exigirInternoValido(nome);
        }
        if (politica === "pular" || politica === "avisar") {
            conferirInterno();
            return false;
        }
        if (politica === "recomecar") {
            guardarCopia(internalDir(), nome);
        }
    }
    gravarJsonAtomico(join(internalDir(), nome), dados);
    if (quebrado) {
        conferirInterno();
    }
    return true;
}

// ---------------------------------------------------------------------------
// Varredura e aviso
// ---------------------------------------------------------------------------

function listarJson(pasta: string): string[] {
    try {
        return readdirSync(join(internalDir(), pasta), { withFileTypes: true })
            .filter((e) => e.isFile() && NOME_JSON.test(e.name))
            .map((e) => (pasta === "" ? e.name : `${pasta}/${e.name}`))
            // Payload de sessão: é gravado direto e some em seguida; o hook já cuida dos que sobram.
            .filter((nome) => !nome.startsWith("hook-session-"))
            .sort();
    } catch {
        return []; // a pasta ainda não existe
    }
}

export type Invalido = {
    nome: string;
    erro: string;
    /** `false`: arquivo que o código não conhece, então não se sabe qual trava usar. */
    conhecido: boolean;
    /** Chaves salvas (objeto) ou quantidade de itens (lista). Nunca os valores: há dado pessoal. */
    salvos: string[] | number;
    completo: boolean;
    bytes: number;
    bytesDescartados: number;
    perda: string;
    /** Nada aproveitável num item avulso: o reparo tira o arquivo da pasta. */
    remover: boolean;
};

function examinar(nome: string): Invalido | null {
    const lido = lerArquivo(nome);
    if (lido.tipo !== "invalido") {
        return null;
    }
    const registro = registroDe(nome);
    const { dados, completo, bytesDescartados } = salvar(lido.bytes, registro);
    return {
        nome,
        erro: lido.erro,
        conhecido: registro !== undefined,
        salvos: Array.isArray(dados) ? dados.length : Object.keys(dados ?? {}),
        completo,
        bytes: lido.bytes?.length ?? 0,
        bytesDescartados,
        perda: registro?.perda ?? "não sei para que serve este arquivo",
        remover: registro?.avulso === true && dados === null,
    };
}

function salvar(bytes: Buffer | null, registro: Arquivo | undefined): ReturnType<typeof recuperar> {
    const conteudo = bytes ?? Buffer.alloc(0);
    const achado = recuperar(conteudo, registro?.raiz ?? "objeto");
    return registro?.avulso === true && !achado.completo
        ? { dados: null, completo: false, bytesDescartados: conteudo.length }
        : achado;
}

/** Todos os JSON inválidos de `.brain/`. Só lê. */
export function varrerInterno(): Invalido[] {
    return ["", ...Object.keys(PASTAS)].flatMap(listarJson).flatMap((nome) => examinar(nome) ?? []);
}

export const COMPONENTE_INTERNO = "estado-interno";
const MAX_NOMES = 5;

/**
 * Mantém UM aviso na Saúde com todos os inválidos, e só regrava quando a lista muda: assim o
 * horário do aviso é o de quando quebrou, e várias leituras não viram vários avisos. Nunca lança.
 */
export function conferirInterno(): Invalido[] {
    try {
        const todos = varrerInterno();
        // Gravar qualquer coisa na Saúde já conserta o saude.json (ver recordHealth).
        const invalidos = todos.filter((i) => i.nome !== "saude.json");
        const atual = readHealth()[COMPONENTE_INTERNO];
        if (invalidos.length > 0) {
            const nomes = invalidos.slice(0, MAX_NOMES).map((i) => i.nome).join(", ");
            const resto = invalidos.length > MAX_NOMES ? ` e mais ${invalidos.length - MAX_NOMES}` : "";
            const detalhe = `JSON inválido em .brain: ${nomes}${resto}. Veja: brain saude reparar`;
            if (atual === undefined || atual.ok || atual.detail !== detalhe || todos.length !== invalidos.length) {
                recordHealth(COMPONENTE_INTERNO, false, detalhe);
            }
        } else if ((atual !== undefined && !atual.ok) || todos.length > 0) {
            recordHealth(COMPONENTE_INTERNO, true);
        }
        return invalidos;
    } catch {
        return []; // conferir é um extra: nunca derruba sessão nem hook
    }
}

// ---------------------------------------------------------------------------
// Reparo
// ---------------------------------------------------------------------------

export type Reparo =
    | { feito: false; motivo: "desconhecido" | "nada-a-reparar" }
    | { feito: true; copia: string; antes: Invalido };

/**
 * Conserta um arquivo, com a trava de quem o grava e uma cópia conferida do original. Relê já com a
 * trava: um job pode ter consertado o arquivo enquanto esperávamos.
 */
export function repararInterno(nome: string): Reparo {
    const registro = registroDe(nome);
    if (registro === undefined) {
        return { feito: false, motivo: "desconhecido" };
    }
    const consertar = (): Reparo => {
        const lido = lerArquivo(nome);
        const antes = examinar(nome);
        if (lido.tipo !== "invalido" || antes === null) {
            return { feito: false, motivo: "nada-a-reparar" };
        }
        if (lido.bytes === null) {
            throw new Error(`.brain/${nome}: ${lido.erro}; não há como guardar a cópia, então não mexi.`);
        }
        const copia = guardarCopia(internalDir(), nome);
        const caminho = join(internalDir(), nome);
        if (antes.remover) {
            rmSync(caminho);
        } else {
            gravarJsonAtomico(caminho, salvar(lido.bytes, registro).dados ?? (registro.raiz === "lista" ? [] : {}));
        }
        return { feito: true, copia, antes };
    };
    const resultado = registro.trava === null ? consertar() : withLockSync(registro.trava, consertar);
    conferirInterno();
    return resultado;
}

/** O nome é de um arquivo que o reparo sabe tratar? */
export function internoConhecido(nome: string): boolean {
    return registroDe(nome) !== undefined;
}
