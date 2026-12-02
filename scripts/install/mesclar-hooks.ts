// Mescla (ou remove) os hooks do brain no `~/.claude/settings.json` do Claude Code.
//
// Por que isto é um script Node e não um `sed`: o settings.json é um JSON que outras
// ferramentas (o Orca, por exemplo) também escrevem. Editar JSON como texto corrompe fácil;
// aqui lemos, mexemos na estrutura e só então gravamos, com várias travas de segurança.
//
// Uso:
//   tsx scripts/install/mesclar-hooks.ts --settings <arq> --modelo <arq> --repo <dir>
//       [--registro <arq>] [--aplicar] [--remover]
//
//   --settings  settings.json do Claude Code (pode não existir ainda)
//   --modelo    scripts/install/claude-hooks.json (com o marcador <CAMINHO_DO_REPO>)
//   --repo      raiz deste repositório; substitui <CAMINHO_DO_REPO> (escapado para o shell)
//   --registro  registro de propriedade (instalacao.json): o que a mescla acrescentou fica
//               anotado ali, e `--remover` só tira o que estiver anotado
//   --aplicar   grava de verdade; sem ele é só simulação (não altera nada)
//   --remover   desfaz: tira só os hooks que o instalador registrou. Sem registro, apenas
//               LISTA o que removeria (nunca remove nada)
//
// Garantias (cada uma tem teste em tests/instalador-hooks.test.ts):
//   - nunca remove nem reordena entradas que já existiam, em nenhum evento;
//   - só acrescenta se o comando do brain ainda não estiver lá (idempotente);
//   - o caminho do repositório entra no comando escapado com aspas simples quando precisa;
//   - faz backup `settings.json.bak-<data>` antes de qualquer alteração;
//   - valida o JSON resultante antes de gravar;
//   - logo antes do rename relê o arquivo: se ele mudou desde a leitura inicial (outra
//     ferramenta escreveu), refaz a mescla sobre o conteúdo novo, até 3 tentativas;
//   - grava de forma atômica (arquivo temporário + rename).
//
// Saída: linhas já prontas para o instalador, começando por [ok], [faria] ou [aviso].

import { createHash } from "node:crypto";
import {
    chmodSync,
    existsSync,
    mkdirSync,
    readFileSync,
    realpathSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";

const MARCADOR_REPO = "<CAMINHO_DO_REPO>";
const MAX_TENTATIVAS = 3;

type Json = Record<string, unknown>;
type Hook = { type?: unknown; command?: unknown; [chave: string]: unknown };
type Grupo = { matcher?: unknown; hooks: Hook[]; [chave: string]: unknown };
export type Entrada = { evento: string; comando: string };

class ErroInstalador extends Error {}

function ehObjeto(valor: unknown): valor is Json {
    return typeof valor === "object" && valor !== null && !Array.isArray(valor);
}

/** Escapa um texto para o shell com aspas simples (`'` vira `'\''`), só quando precisa. */
export function escaparParaShell(texto: string): string {
    if (texto.length > 0 && /^[A-Za-z0-9_@%+=:,./-]+$/.test(texto)) {
        return texto;
    }
    return `'${texto.replace(/'/g, "'\\''")}'`;
}

function lerJson(caminho: string, descricao: string, texto?: string): Json {
    let bruto: unknown;
    try {
        bruto = JSON.parse(texto ?? readFileSync(caminho, "utf-8")) as unknown;
    } catch (erro) {
        const motivo = erro instanceof Error ? erro.message : String(erro);
        throw new ErroInstalador(`${descricao} (${caminho}) não é um JSON válido: ${motivo}`);
    }
    if (!ehObjeto(bruto)) {
        throw new ErroInstalador(`${descricao} (${caminho}) precisa ser um objeto JSON.`);
    }
    return bruto;
}

/**
 * Eventos do modelo: `{ SessionStart: [grupo, ...], ... }`. O marcador do repositório é
 * trocado DEPOIS de ler o JSON, comando por comando, e com o caminho escapado para o shell:
 * assim um caminho com espaço, aspas ou barra invertida não quebra nem o JSON nem o comando.
 */
function carregarModelo(caminhoModelo: string, repo: string): Record<string, Grupo[]> {
    const modelo = lerJson(caminhoModelo, "O modelo de hooks");
    const hooks = modelo["hooks"];
    if (!ehObjeto(hooks)) {
        throw new ErroInstalador(`O modelo ${caminhoModelo} não tem o objeto "hooks".`);
    }

    const repoEscapado = escaparParaShell(repo);
    const eventos: Record<string, Grupo[]> = {};
    for (const [evento, grupos] of Object.entries(hooks)) {
        if (!Array.isArray(grupos)) {
            throw new ErroInstalador(`Modelo: "hooks.${evento}" precisa ser uma lista.`);
        }
        eventos[evento] = grupos.map((grupo) => {
            if (!ehObjeto(grupo) || !Array.isArray(grupo["hooks"])) {
                throw new ErroInstalador(`Modelo: grupo inválido em "hooks.${evento}".`);
            }
            const hooksDoGrupo = (grupo["hooks"] as Hook[]).map((hook) =>
                typeof hook["command"] === "string"
                    ? { ...hook, command: hook["command"].split(MARCADOR_REPO).join(repoEscapado) }
                    : hook,
            );
            return { ...grupo, hooks: hooksDoGrupo } as Grupo;
        });
    }
    return eventos;
}

/** Lista as entradas (grupos) de um evento no settings; aceita ausência, recusa formato estranho. */
function gruposDoEvento(settings: Json, evento: string): Grupo[] {
    const hooks = settings["hooks"];
    if (hooks === undefined) {
        return [];
    }
    if (!ehObjeto(hooks)) {
        throw new ErroInstalador('O campo "hooks" do settings.json não é um objeto; não vou mexer.');
    }
    const grupos = hooks[evento];
    if (grupos === undefined) {
        return [];
    }
    if (!Array.isArray(grupos)) {
        throw new ErroInstalador(`"hooks.${evento}" no settings.json não é uma lista; não vou mexer.`);
    }
    return grupos as Grupo[];
}

function comandosDe(grupos: Grupo[]): string[] {
    const comandos: string[] = [];
    for (const grupo of grupos) {
        if (!ehObjeto(grupo) || !Array.isArray(grupo.hooks)) {
            continue;
        }
        for (const hook of grupo.hooks) {
            if (ehObjeto(hook) && typeof hook["command"] === "string") {
                comandos.push(hook["command"]);
            }
        }
    }
    return comandos;
}

/**
 * "Assinatura" do comando do brain: o que vem depois de `bin/brain` (ex.: `hook session-start`).
 * Serve para reconhecer um hook do brain que aponta para OUTRO caminho (outro clone do repo).
 */
function assinaturaBrain(comando: string): string | null {
    const achado = /(?:^|\/)bin\/brain\s+(.+)$/.exec(comando.trim());
    return achado?.[1]?.trim() ?? null;
}

export type ResultadoMescla = {
    settings: Json;
    adicionados: string[];
    /** As mesmas entradas de `adicionados`, em forma estruturada (é o que vai para o registro). */
    entradas: Entrada[];
    jaPresentes: string[];
    conflitos: string[];
};

/** Calcula o settings resultante da mescla, sem tocar em disco. */
export function mesclar(settings: Json, modelo: Record<string, Grupo[]>): ResultadoMescla {
    const novo = structuredClone(settings);
    const adicionados: string[] = [];
    const entradas: Entrada[] = [];
    const jaPresentes: string[] = [];
    const conflitos: string[] = [];

    for (const [evento, gruposModelo] of Object.entries(modelo)) {
        const existentes = comandosDe(gruposDoEvento(novo, evento));

        for (const grupoModelo of gruposModelo) {
            const faltantes: Hook[] = [];
            for (const hook of grupoModelo.hooks) {
                const comando = typeof hook["command"] === "string" ? hook["command"] : "";
                if (existentes.includes(comando)) {
                    jaPresentes.push(`${evento}: ${comando}`);
                    continue;
                }

                const assinatura = assinaturaBrain(comando);
                const parecido = existentes.find(
                    (existente) => assinatura !== null && assinaturaBrain(existente) === assinatura,
                );
                if (parecido !== undefined) {
                    conflitos.push(`${evento}: já existe "${parecido}"; não acrescentei "${comando}"`);
                    continue;
                }

                faltantes.push(hook);
                adicionados.push(`${evento}: ${comando}`);
                entradas.push({ evento, comando });
            }

            if (faltantes.length === 0) {
                continue;
            }

            if (!ehObjeto(novo["hooks"])) {
                novo["hooks"] = {};
            }
            const hooksNovo = novo["hooks"] as Json;
            const lista = (hooksNovo[evento] as Grupo[] | undefined) ?? [];
            // Entra como um grupo novo no FIM da lista: o que já existia fica intacto.
            lista.push({ ...grupoModelo, hooks: faltantes });
            hooksNovo[evento] = lista;
        }
    }

    return { settings: novo, adicionados, entradas, jaPresentes, conflitos };
}

export type ResultadoRemocao = { settings: Json; removidos: string[]; entradas: Entrada[] };

const chaveEntrada = (evento: string, comando: string): string => `${evento}\n${comando}`;

/**
 * Tira do settings só os comandos EXATOS do modelo. Com `permitidos`, tira apenas os que o
 * registro diz que o instalador acrescentou: um hook idêntico que já existia antes fica.
 */
export function remover(
    settings: Json,
    modelo: Record<string, Grupo[]>,
    permitidos?: ReadonlySet<string>,
): ResultadoRemocao {
    const novo = structuredClone(settings);
    const removidos: string[] = [];
    const entradas: Entrada[] = [];

    for (const [evento, gruposModelo] of Object.entries(modelo)) {
        const nossos = new Set(
            gruposModelo
                .flatMap((g) => comandosDe([g]))
                .filter((comando) => permitidos === undefined || permitidos.has(chaveEntrada(evento, comando))),
        );
        const grupos = gruposDoEvento(novo, evento);
        if (grupos.length === 0) {
            continue;
        }

        const mantidos: Grupo[] = [];
        for (const grupo of grupos) {
            if (!ehObjeto(grupo) || !Array.isArray(grupo.hooks)) {
                mantidos.push(grupo);
                continue;
            }
            const restantes = grupo.hooks.filter((hook) => {
                const comando = ehObjeto(hook) ? hook["command"] : undefined;
                if (typeof comando === "string" && nossos.has(comando)) {
                    removidos.push(`${evento}: ${comando}`);
                    entradas.push({ evento, comando });
                    return false;
                }
                return true;
            });
            // Grupo que ficou vazio só existia por causa do brain; os outros ficam como estão.
            if (restantes.length > 0 || restantes.length === grupo.hooks.length) {
                mantidos.push({ ...grupo, hooks: restantes });
            }
        }

        const hooksNovo = novo["hooks"] as Json;
        if (mantidos.length > 0) {
            hooksNovo[evento] = mantidos;
        } else {
            delete hooksNovo[evento];
        }
    }

    const hooksFinal = novo["hooks"];
    if (removidos.length > 0 && ehObjeto(hooksFinal) && Object.keys(hooksFinal).length === 0) {
        delete novo["hooks"];
    }

    return { settings: novo, removidos, entradas };
}

function detectarIndentacao(texto: string): string {
    const achado = /^([ \t]+)"/m.exec(texto);
    return achado?.[1] ?? "  ";
}

function carimbo(): string {
    const d = new Date();
    const p = (n: number, largura = 2): string => String(n).padStart(largura, "0");
    return (
        `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
        `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
    );
}

function hashDe(texto: string | null): string {
    return texto === null ? "ausente" : createHash("sha256").update(texto).digest("hex");
}

function lerSeExiste(caminho: string): string | null {
    return existsSync(caminho) ? readFileSync(caminho, "utf-8") : null;
}

/** Mesma validação da gravação: o texto precisa voltar a ser JSON e preservar todo comando original. */
function validarAntesDeGravar(texto: string, original: Json, preservar: boolean): void {
    const relido = lerJson("(resultado)", "O settings.json resultante", texto);
    if (!preservar) {
        return;
    }
    const hooksOriginal = ehObjeto(original["hooks"]) ? original["hooks"] : {};
    for (const evento of Object.keys(hooksOriginal)) {
        const antes = comandosDe(gruposDoEvento(original, evento));
        const depois = comandosDe(gruposDoEvento(relido, evento));
        const perdidos = antes.filter((comando) => !depois.includes(comando));
        if (perdidos.length > 0) {
            throw new ErroInstalador(
                `Validação falhou: a mescla perderia hooks existentes de ${evento}. Nada foi gravado.`,
            );
        }
    }
}

function gravarAtomico(destino: string, conteudo: string): void {
    const alvo = existsSync(destino) ? realpathSync(destino) : destino;
    mkdirSync(dirname(alvo), { recursive: true });
    const temporario = join(dirname(alvo), `.${basename(alvo)}.${process.pid}.tmp`);
    try {
        writeFileSync(temporario, conteudo, "utf-8");
        if (existsSync(alvo)) {
            chmodSync(temporario, statSync(alvo).mode & 0o777);
        }
        renameSync(temporario, alvo);
    } catch (erro) {
        if (existsSync(temporario)) {
            unlinkSync(temporario);
        }
        throw erro;
    }
}

/** Backup com o conteúdo EXATO sobre o qual a mescla foi calculada (não o que estiver no disco depois). */
function fazerBackup(arquivo: string, conteudo: string): string {
    const destino = `${arquivo}.bak-${carimbo()}`;
    writeFileSync(destino, conteudo, { encoding: "utf-8", mode: statSync(realpathSync(arquivo)).mode & 0o777 });
    return destino;
}

// --- Registro de propriedade (instalacao.json) -------------------------------------------

function lerRegistro(caminho: string): Json | null {
    if (!existsSync(caminho)) {
        return null;
    }
    return lerJson(caminho, "O registro de instalação");
}

function registroNovo(repo: string): Json {
    return { versao: 1, repo, criadoEm: new Date().toISOString() };
}

function entradasDoRegistro(registro: Json | null): Entrada[] {
    const hooks = registro?.["hooks"];
    if (!ehObjeto(hooks) || !Array.isArray(hooks["entradas"])) {
        return [];
    }
    return (hooks["entradas"] as unknown[]).flatMap((item) =>
        ehObjeto(item) && typeof item["evento"] === "string" && typeof item["comando"] === "string"
            ? [{ evento: item["evento"], comando: item["comando"] }]
            : [],
    );
}

function backupsDoRegistro(registro: Json): string[] {
    return Array.isArray(registro["backups"]) ? (registro["backups"] as string[]) : [];
}

/** Anota no registro as entradas acrescentadas e o backup (antes do rename do settings). */
function registrarAdicao(caminhoRegistro: string, repo: string, settings: string, novas: Entrada[], backup: string | null): void {
    const registro = lerRegistro(caminhoRegistro) ?? registroNovo(repo);
    const entradas = entradasDoRegistro(registro);
    for (const nova of novas) {
        if (!entradas.some((e) => e.evento === nova.evento && e.comando === nova.comando)) {
            entradas.push(nova);
        }
    }
    registro["hooks"] = { settings, entradas };
    if (backup !== null) {
        registro["backups"] = [...new Set([...backupsDoRegistro(registro), backup])];
    }
    gravarAtomico(caminhoRegistro, `${JSON.stringify(registro, null, 2)}\n`);
}

/** Tira do registro as entradas processadas (e a seção inteira se não sobrar nenhuma). */
function registrarRemocao(caminhoRegistro: string, processadas: Entrada[], backup: string | null): void {
    const registro = lerRegistro(caminhoRegistro);
    if (registro === null) {
        return;
    }
    const restantes = entradasDoRegistro(registro).filter(
        (e) => !processadas.some((p) => p.evento === e.evento && p.comando === e.comando),
    );
    const hooks = registro["hooks"];
    if (restantes.length === 0) {
        delete registro["hooks"];
    } else if (ehObjeto(hooks)) {
        registro["hooks"] = { ...hooks, entradas: restantes };
    }
    if (backup !== null) {
        registro["backups"] = [...new Set([...backupsDoRegistro(registro), backup])];
    }
    gravarAtomico(caminhoRegistro, `${JSON.stringify(registro, null, 2)}\n`);
}

export type OpcoesExecucao = {
    settings: string;
    modelo: string;
    repo: string;
    aplicar: boolean;
    desfazer: boolean;
    /** Caminho do instalacao.json. Sem ele, `desfazer` só lista (nunca remove). */
    registro?: string;
    /** Gancho de teste: roda logo antes de o settings.json ser relido para conferir mudança externa. */
    aoReler?: (tentativa: number) => void;
};

export function executar(opcoes: OpcoesExecucao): { linhas: string[]; codigo: number } {
    const { settings: caminho, desfazer } = opcoes;
    const modelo = carregarModelo(opcoes.modelo, opcoes.repo);
    const registro = opcoes.registro !== undefined ? lerRegistro(opcoes.registro) : null;
    const linhas: string[] = [];

    // Sem registro não sabemos o que é nosso: remover vira apenas uma listagem.
    const semRegistro = desfazer && registro === null;
    const aplicar = opcoes.aplicar && !semRegistro;
    const permitidos = desfazer && registro !== null
        ? new Set(entradasDoRegistro(registro).map((e) => chaveEntrada(e.evento, e.comando)))
        : undefined;

    if (semRegistro && opcoes.aplicar) {
        linhas.push("[aviso] sem registro de instalação: só listo o que removeria, nada é removido");
    }

    for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
        const textoLido = lerSeExiste(caminho);
        const existe = textoLido !== null;
        const original: Json = existe && textoLido.trim().length > 0
            ? lerJson(caminho, "O settings.json", textoLido)
            : {};

        const resultado = desfazer ? remover(original, modelo, permitidos) : mesclar(original, modelo);
        const entradas = resultado.entradas;
        const mudou = entradas.length > 0;

        if (!desfazer) {
            for (const conflito of (resultado as ResultadoMescla).conflitos) {
                linhas.push(`[aviso] hook do brain com outro caminho (${conflito})`);
            }
        }

        if (!mudou) {
            // Entradas registradas que já não estão no settings (apagadas à mão): limpa o registro.
            if (desfazer && aplicar && opcoes.registro !== undefined && permitidos !== undefined && permitidos.size > 0) {
                registrarRemocao(opcoes.registro, entradasDoRegistro(registro), null);
            }
            linhas.push(
                desfazer
                    ? `[ok] nenhum hook do brain registrado em ${caminho} (nada a remover)`
                    : `[ok] hooks do brain já estão em ${caminho}`,
            );
            return { linhas, codigo: 0 };
        }

        const lista = desfazer
            ? (resultado as ResultadoRemocao).removidos
            : (resultado as ResultadoMescla).adicionados;
        const verbo = desfazer ? "remover" : "acrescentar";

        if (!aplicar) {
            linhas.push(
                `[faria] ${verbo} ${lista.length} hook(s) do brain em ${caminho}` +
                    (existe ? " (com backup; as outras entradas ficam intactas)" : " (arquivo novo)"),
            );
            for (const item of lista) {
                linhas.push(`        ${item}`);
            }
            return { linhas, codigo: 0 };
        }

        const indentacao = detectarIndentacao(textoLido ?? "");
        const terminaComQuebra = !existe || (textoLido ?? "").endsWith("\n");
        const saida = JSON.stringify(resultado.settings, null, indentacao) + (terminaComQuebra ? "\n" : "");
        validarAntesDeGravar(saida, original, !desfazer);

        // Logo antes de gravar: o arquivo continua igual ao que lemos? Outra ferramenta (o Orca,
        // por exemplo) pode ter escrito nele durante o nosso cálculo. Se mudou, refazemos tudo
        // sobre o conteúdo novo, para nunca desfazer a escrita dela.
        opcoes.aoReler?.(tentativa);
        if (hashDe(lerSeExiste(caminho)) !== hashDe(textoLido)) {
            continue;
        }

        const backup = existe && textoLido.length > 0 ? fazerBackup(caminho, textoLido) : null;
        if (!desfazer && opcoes.registro !== undefined) {
            // Registro ANTES do rename: se a gravação falhar, sobra uma anotação inofensiva
            // (remover algo que não está lá), nunca uma entrada nossa sem anotação.
            registrarAdicao(opcoes.registro, opcoes.repo, caminho, entradas, backup);
        }
        gravarAtomico(caminho, saida);
        if (desfazer && opcoes.registro !== undefined) {
            registrarRemocao(opcoes.registro, entradasDoRegistro(registro), backup);
        }

        linhas.push(
            `[ok] ${lista.length} hook(s) do brain ${desfazer ? "removidos de" : "acrescentados em"} ${caminho}` +
                (backup !== null ? ` (backup: ${backup})` : ""),
        );
        for (const item of lista) {
            linhas.push(`        ${item}`);
        }
        return { linhas, codigo: 0 };
    }

    linhas.push(
        `[aviso] ${caminho} continuou mudando durante a mescla (${MAX_TENTATIVAS} tentativas). Nada foi gravado.`,
    );
    return { linhas, codigo: 1 };
}

function main(argv: string[]): number {
    const { values } = parseArgs({
        args: argv,
        options: {
            settings: { type: "string" },
            modelo: { type: "string" },
            repo: { type: "string" },
            registro: { type: "string" },
            aplicar: { type: "boolean", default: false },
            remover: { type: "boolean", default: false },
        },
    });

    if (values.settings === undefined || values.modelo === undefined || values.repo === undefined) {
        process.stderr.write(
            "Uso: mesclar-hooks.ts --settings <arq> --modelo <arq> --repo <dir> [--registro <arq>] [--aplicar] [--remover]\n",
        );
        return 2;
    }

    try {
        const base = {
            settings: values.settings,
            modelo: values.modelo,
            repo: values.repo,
            aplicar: values.aplicar,
            desfazer: values.remover,
        };
        const { linhas, codigo } = executar(
            values.registro !== undefined ? { ...base, registro: values.registro } : base,
        );
        process.stdout.write(`${linhas.join("\n")}\n`);
        return codigo;
    } catch (erro) {
        const mensagem = erro instanceof Error ? erro.message : String(erro);
        process.stdout.write(`[aviso] ${mensagem} Nada foi alterado.\n`);
        return 1;
    }
}

if (import.meta.filename === process.argv[1] || process.argv[1]?.endsWith("mesclar-hooks.ts")) {
    process.exitCode = main(process.argv.slice(2));
}
