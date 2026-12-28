// Leitura, gravação e recuperação dos arquivos JSON de `.brain/`, sem saber para que cada um serve.
// Quem conhece os arquivos (trava, política, consequência) é `estado-interno.ts`. Ficam separados
// porque `health.ts` precisa só desta parte, e `estado-interno.ts` precisa de `health.ts`.

import { randomBytes } from "node:crypto";
import { constants, copyFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export type Raiz = "objeto" | "lista";

export type Leitura =
    | { tipo: "ausente" }
    | { tipo: "valido"; dados: unknown }
    /** `bytes` é `null` quando nem deu para ler o arquivo (permissão, é uma pasta...). */
    | { tipo: "invalido"; erro: string; bytes: Buffer | null };

export type Recuperacao = {
    /** O que se salva com certeza, ou `null` se nada. */
    dados: Record<string, unknown> | unknown[] | null;
    /** O arquivo tinha um JSON completo e só sobrou lixo depois do fim. */
    completo: boolean;
    bytesDescartados: number;
};

function raizConfere(dados: unknown, raiz: Raiz): dados is Record<string, unknown> | unknown[] {
    return typeof dados === "object" && dados !== null && Array.isArray(dados) === (raiz === "lista");
}

function tentarJson(texto: string): unknown {
    try {
        return JSON.parse(texto) as unknown;
    } catch {
        return undefined;
    }
}

/** Distingue "não existe" de "existe e está quebrado", que o antigo `catch { return {} }` misturava. */
export function lerJson(caminho: string, raiz: Raiz): Leitura {
    let bytes: Buffer;
    try {
        bytes = readFileSync(caminho);
    } catch (error) {
        const codigo = (error as NodeJS.ErrnoException).code ?? "desconhecido";
        return codigo === "ENOENT"
            ? { tipo: "ausente" }
            : { tipo: "invalido", erro: `não consegui ler (${codigo})`, bytes: null };
    }
    const dados = tentarJson(bytes.toString("utf-8"));
    if (raizConfere(dados, raiz)) {
        return { tipo: "valido", dados };
    }
    // A mensagem do JSON.parse cita um trecho do conteúdo, que pode ser pessoal: aqui vai uma nossa.
    let erro = "JSON quebrado ou cortado no meio";
    if (bytes.length === 0) {
        erro = "arquivo vazio";
    } else if (dados !== undefined) {
        erro = `esperava ${raiz === "lista" ? "uma lista" : "um objeto"} na raiz`;
    } else if (recuperar(bytes, raiz).completo) {
        erro = "sobra texto depois do fim do JSON";
    }
    return { tipo: "invalido", erro, bytes };
}

/**
 * O que dá para salvar com certeza. Só dois casos contam: um JSON completo seguido de sobra, ou as
 * entradas de primeiro nível seguidas de vírgula. A última entrada de um arquivo cortado nunca
 * entra, mesmo que pareça inteira: `12` pode ser o começo de `123`.
 */
export function recuperar(bytes: Buffer, raiz: Raiz): Recuperacao {
    const [abre, fecha] = raiz === "lista" ? ["[", "]"] : ["{", "}"];
    let texto = bytes.toString("utf-8");
    // Byte que não é UTF-8 vira "\uFFFD" sem aviso. Dali em diante nada é certo.
    const devolta = Buffer.from(texto, "utf-8");
    if (!devolta.equals(bytes)) {
        let i = 0;
        while (i < bytes.length && bytes[i] === devolta[i]) i++;
        texto = bytes.subarray(0, i).toString("utf-8");
    }

    const resultado = (dados: Recuperacao["dados"], completo: boolean, fim: number): Recuperacao => ({
        dados,
        completo,
        bytesDescartados: bytes.length - Buffer.byteLength(texto.slice(0, fim), "utf-8"),
    });

    const inicio = texto.search(/\S/);
    if (inicio === -1 || texto[inicio] !== abre) {
        return resultado(null, false, 0);
    }

    let nivel = 0;
    let emTexto = false;
    const virgulas: number[] = [];
    for (let i = inicio; i < texto.length; i++) {
        const c = texto[i];
        if (emTexto) {
            if (c === "\\") i++;
            else if (c === '"') emTexto = false;
        } else if (c === '"') {
            emTexto = true;
        } else if (c === "{" || c === "[") {
            nivel++;
        } else if (c === "}" || c === "]") {
            nivel--;
            if (nivel === 0) {
                const dados = tentarJson(texto.slice(inicio, i + 1));
                if (raizConfere(dados, raiz)) {
                    // A quebra de linha final é do próprio arquivo, não sobra.
                    return resultado(dados, true, texto[i + 1] === "\n" ? i + 2 : i + 1);
                }
                break;
            }
        } else if (c === "," && nivel === 1) {
            virgulas.push(i);
        }
    }

    // Entrada por entrada, até a primeira que não se lê sozinha.
    let fim = inicio + 1;
    for (const virgula of virgulas) {
        const de = fim === inicio + 1 ? fim : fim + 1;
        const entrada = tentarJson(`${abre}${texto.slice(de, virgula)}${fecha}`);
        if (!raizConfere(entrada, raiz) || Object.keys(entrada).length !== 1) {
            break;
        }
        fim = virgula;
    }
    if (fim === inicio + 1) {
        return resultado(null, false, 0);
    }
    const dados = tentarJson(`${texto.slice(inicio, fim)}${fecha}`);
    return raizConfere(dados, raiz) ? resultado(dados, false, fim) : resultado(null, false, 0);
}

/** Temporário na mesma pasta e `rename`: quem lê vê o arquivo antigo ou o novo, nunca a metade. */
export function gravarJsonAtomico(destino: string, dados: unknown): void {
    mkdirSync(dirname(destino), { recursive: true });
    const tmp = join(dirname(destino), `.${basename(destino)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
    try {
        writeFileSync(tmp, `${JSON.stringify(dados, null, 2)}\n`, "utf-8");
        renameSync(tmp, destino);
    } catch (error) {
        rmSync(tmp, { force: true });
        throw error;
    }
}

/**
 * Copia `<interno>/<nome>` para `<interno>/corrompidos/` e confere byte a byte. Lança se não
 * conseguir: sem cópia, ninguém pode mexer no original. Devolve o caminho relativo a `interno`.
 */
export function guardarCopia(interno: string, nome: string): string {
    const original = join(interno, nome);
    const quando = new Date().toISOString().replace(/[:.]/g, "-");
    const relativo = join("corrompidos", `${nome.replaceAll("/", "-")}.${quando}`);
    const copia = join(interno, relativo);
    mkdirSync(dirname(copia), { recursive: true });
    copyFileSync(original, copia, constants.COPYFILE_EXCL);
    if (!readFileSync(copia).equals(readFileSync(original))) {
        throw new Error(`A cópia de ${nome} não ficou igual ao original; nada foi alterado.`);
    }
    return relativo;
}
