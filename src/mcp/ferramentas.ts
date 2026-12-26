// As ferramentas do servidor MCP, sem o transporte. Duas entradas usam este módulo:
// src/mcp-server.ts (stdio, um processo por sessão) e src/mcp-http.ts (um processo para todas).
//
// A divisão de trabalho:
//   - este servidor RECUPERA os trechos relevantes (Ollama + índice local)
//   - o Claude Code REDIGE a resposta a partir deles
//
// ⚠️ No stdio, a saída padrão é o canal do protocolo: qualquer console.log() aqui derrubaria a
// conexão. Para depurar, use console.error(), que vai para stderr.

import { existsSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import {
    EMBEDDING_MODEL,
    EmbeddingUnavailableError,
    SEMANTIC_FALLBACK_WARNING,
    embed,
    embeddingStatus,
} from "../embed.js";
import { recordHealth } from "../health.js";
import { buildVaultIndex, isVaultStale } from "../indexer.js";
import { isSuperseded, isWikiPage, type NoteMeta } from "../frontmatter.js";
import { problemaNaRelacao, type Relacao } from "../vault/relacao.js";
import { registrarLeitura } from "../leituras.js";
import { saveNote } from "../notes.js";
import { findNearestNotes, type NearestNotesResult } from "../revisao-similares.js";
import { getSearchable, hybridSearch, lexicalSearch, listVaults, relatedWikiPage, type SearchHit } from "../store.js";
import { commitVault } from "../vault/git.js";
import { expandHome, isValidSlug, projectDir } from "../vault/paths.js";
import { addProject, getProject } from "../vault/projects.js";
import {
    listVaultFiles,
    loadVaultConfig,
} from "../vaults.js";

const DEFAULT_LIMIT = 5;

// Medido em `npm run eval`: o pior acerto legítimo fica em 0,377 e o melhor falso
// positivo em 0,353 — margem estreitíssima. Por isso este número não CORTA nada,
// apenas sinaliza; quem decide relevância é a leitura do conteúdo.
const WEAK_SIMILARITY = 0.40;

// Acima disso a revisão vira despejo: muitas linhas para o Claude comparar de uma vez,
// e ~1s de embedding por decisão a mais de espera.
const MAX_DECISIONS = 10;

/**
 * Garante que o índice reflete o estado atual das notas antes de responder.
 *
 * Sem isto, editar uma nota e perguntar em seguida devolveria o texto antigo — sem
 * erro e sem aviso, que é a pior falha possível numa ferramenta de memória. A
 * verificação é barata (só `stat` nos arquivos) e a reindexação é incremental, então
 * o caso comum — nada mudou — custa milissegundos.
 */
type RefreshResult = {
    staleSkipped: boolean;
    reason?: string;
};

async function refreshIfStale(vault?: string): Promise<RefreshResult> {
    const config = loadVaultConfig();
    const names = vault === undefined ? Object.keys(config) : [vault];
    let statusCheck: { ok: boolean; reason?: string } | undefined;
    let staleSkipped = false;
    let skipReason: string | undefined;

    for (const name of names) {
        const vaultConfig = config[name];
        if (vaultConfig === undefined) {
            continue;
        }

        try {
            if (!isVaultStale(name, vaultConfig)) {
                continue;
            }

            // Antes de reindexar, confirma que o Ollama + modelo estão no ar.
            // Sem isso, buildVaultIndex gravaria um índice incompleto por cima do antigo.
            statusCheck ??= await embeddingStatus();
            if (!statusCheck.ok) {
                staleSkipped = true;
                skipReason ??= statusCheck.reason ?? "embeddings indisponíveis";
                recordHealth("ollama", false, statusCheck.reason);
                recordHealth("reindex", false, `${name}: ${skipReason}`);
                console.error(
                    `[dev-second-brain] "${name}" mudou, mas embeddings indisponíveis `
                    + `(${skipReason}) — mantendo índice anterior.`,
                );
                continue;
            }

            console.error(`[dev-second-brain] "${name}" mudou — reindexando...`);
            const result = await indexar(name, vaultConfig);
            console.error(
                `[dev-second-brain] "${name}" atualizado: ${result.computed} novos, `
                + `${result.reused} reaproveitados (${result.elapsedSeconds.toFixed(1)}s)`,
            );
            recordHealth("ollama", true, EMBEDDING_MODEL);
            recordHealth(
                "reindex",
                result.failures.length === 0,
                result.failures.length === 0
                    ? `${name}: ${result.chunkCount} trechos`
                    : `${name}: ${result.failures.length} falha(s)`,
            );
        } catch (error) {
            // Uma fonte inacessível ou falha de embedding não pode apagar o índice antigo
            // nem impedir a busca no que já está indexado.
            const detail = error instanceof Error ? error.message : String(error);
            staleSkipped = true;
            skipReason ??= detail;
            if (error instanceof EmbeddingUnavailableError) {
                recordHealth("ollama", false, error.message);
            }
            recordHealth("reindex", false, `${name}: ${detail}`);
            console.error(`[dev-second-brain] falha ao reindexar "${name}": ${detail}`);
        }
    }

    return skipReason !== undefined ? { staleSkipped, reason: skipReason } : { staleSkipped };
}

type RegistrarFerramentas = (server: McpServer, projetoDaSessao: () => string | undefined) => void;
const grupos: RegistrarFerramentas[] = [];

/** `projetoDaSessao`: o projeto de quem chama, para contar as buscas. No HTTP não dá para saber. */
export function criarServidor(projetoDaSessao: () => string | undefined = () => undefined): McpServer {
    const server = new McpServer({ name: "dev-second-brain", version: "0.1.0" });
    for (const registrar of grupos) {
        registrar(server, projetoDaSessao);
    }
    return server;
}

/**
 * Uma indexação por vez neste processo: duas sessões gravando no mesmo projeto calculariam o índice
 * a partir da mesma versão, e a última a terminar apagaria o trecho da outra.
 */
let filaDoIndice: Promise<unknown> = Promise.resolve();
function indexar(...args: Parameters<typeof buildVaultIndex>): ReturnType<typeof buildVaultIndex> {
    const vez = filaDoIndice.then(() => buildVaultIndex(...args));
    filaDoIndice = vez.catch(() => undefined);
    return vez;
}

grupos.push((server, projetoDaSessao) => server.registerTool(
    "list_vaults",
    {
        title: "Listar vaults",
        description:
            "Lista os vaults (projetos do vault central e vaults configurados) disponíveis "
            + "no segundo cérebro do Heitor. Use antes de search_notes, save_note ou "
            + "review_decisions quando não souber qual vault corresponde ao projeto "
            + "mencionado na pergunta.",
        inputSchema: {},
    },
    () => {
        const vaults = Array.from(
            new Set([...Object.keys(loadVaultConfig()), ...listVaults()]),
        ).sort();
        const text = vaults.length === 0
            ? "Nenhum vault disponível ainda. Registre um projeto com add_vault ou rode `npm run ingest`."
            : `Vaults disponíveis: ${vaults.join(", ")}`;

        return { content: [{ type: "text", text }] };
    },
));

grupos.push((server, projetoDaSessao) => server.registerTool(
    "search_notes",
    {
        title: "Buscar nas notas",
        description:
            "Busca semântica nas notas pessoais do Heitor — decisões técnicas, contexto de "
            + "projetos e registros de reuniões. Encontra por SIGNIFICADO, não por palavra "
            + "exata, então vale usar a pergunta do usuário como está. "
            + "Use sempre que a pergunta for sobre decisões passadas, o histórico de um "
            + "projeto ou 'o que a gente decidiu sobre X'. "
            + "Cite sempre a nota de origem devolvida em cada resultado. "
            + "IMPORTANTE: a busca SEMPRE devolve os trechos mais próximos, mesmo quando "
            + "nenhum responde à pergunta — a pontuação ordena os resultados entre si e "
            + "não mede relevância absoluta. Leia os trechos e julgue você mesmo se eles "
            + "de fato respondem. Se não responderem, diga que não encontrou registro "
            + "sobre o assunto; nunca construa uma resposta a partir de trechos que só "
            + "compartilham uma palavra com a pergunta.",
        inputSchema: {
            query: z.string().describe("A pergunta ou tema a buscar, em linguagem natural."),
            vault: z.string().optional().describe(
                "Limita a busca a um projeto específico. Omita para buscar em todos os "
                + "vaults — útil em perguntas do tipo 'em quais projetos eu usei X?'.",
            ),
            limit: z.number().int().min(1).max(20).optional().describe(
                `Quantos trechos devolver (padrão ${DEFAULT_LIMIT}).`,
            ),
            since: z.string().optional().describe(
                "Data mínima da nota, no formato AAAA-MM-DD. Use quando a pergunta "
                + "delimitar tempo — 'o que decidimos em julho?' vira since=2026-07-01 "
                + "e until=2026-07-31. A busca semântica NÃO entende datas sozinha; "
                + "sem este filtro, perguntas sobre período não funcionam.",
            ),
            until: z.string().optional().describe("Data máxima da nota, AAAA-MM-DD."),
        },
    },
    async ({ query, vault, limit, since, until }) => {
        registrarLeitura(vault, projetoDaSessao());
        const refresh = await refreshIfStale(vault);
        const searchable = getSearchable(vault);
        const chunks = searchable.chunks;

        if (chunks.length === 0) {
            const available = listVaults();
            const text = vault !== undefined && available.length > 0
                ? `O vault "${vault}" não existe. Disponíveis: ${available.join(", ")}.`
                : "Nenhuma nota indexada. Rode `npm run ingest` no projeto dev-second-brain.";
            return { content: [{ type: "text", text }] };
        }

        const topK = limit ?? DEFAULT_LIMIT;
        let hits: SearchHit[];
        // Canal à parte: a página de wiki nunca disputa vaga com as notas.
        let wiki: SearchHit | null = null;
        let lexicalFallback = false;

        try {
            const queryEmbedding = await embed(query);
            recordHealth("ollama", true, EMBEDDING_MODEL);
            hits = hybridSearch(query, queryEmbedding, searchable, topK, { since, until });
            wiki = relatedWikiPage(query, queryEmbedding, searchable, { since, until });
        } catch (error) {
            if (!(error instanceof EmbeddingUnavailableError)) {
                const detail = error instanceof Error ? error.message : String(error);
                return {
                    content: [{ type: "text", text: `Erro ao buscar nas notas: ${detail}` }],
                    isError: true,
                };
            }
            recordHealth("ollama", false, error.message);
            hits = lexicalSearch(searchable, query, topK, { since, until });
            lexicalFallback = true;
        }

        const reindexNote = refresh.staleSkipped
            ? `⚠ Reindexação automática ignorada (${refresh.reason ?? "falha ao atualizar"}): `
                + "usando o índice anterior sem apagá-lo."
            : undefined;

        return {
            content: [{
                type: "text",
                text: formatHits(query, hits, { lexicalFallback, reindexNote })
                    + formatWikiPage(wiki),
            }],
        };
    },
));

grupos.push((server, projetoDaSessao) => server.registerTool(
    "save_note",
    {
        title: "Registrar nota",
        description:
            "Cria uma nota permanente no segundo cérebro do Heitor, a partir do que foi "
            + "conversado. Use quando ele decidir algo, explicar por que escolheu uma "
            + "abordagem, ou pedir para 'anotar', 'registrar' ou 'guardar' alguma coisa. "
            + "Ofereça registrar quando uma decisão relevante for tomada e ainda não estiver "
            + "anotada. "
            + "Escreva o conteúdo como markdown bem estruturado, em português, com seções "
            + "curtas — e SEMPRE inclua o PORQUÊ da decisão e as alternativas descartadas, "
            + "que é o que o Heitor vai querer lembrar meses depois. Não repita o título no "
            + "corpo: ele já vira o cabeçalho da nota. "
            + "A nota fica buscável imediatamente.",
        inputSchema: {
            vault: z.string().describe(
                "Projeto ao qual a nota pertence. Use list_vaults se não souber o nome.",
            ),
            title: z.string().describe(
                "Título curto e descritivo, ex.: 'Decisão: modelo de embedding'. "
                + "Vira o cabeçalho e o nome do arquivo.",
            ),
            content: z.string().describe(
                "Corpo da nota em markdown, sem repetir o título. Prefira seções como "
                + "'O que ficou decidido', 'Por quê', 'Alternativas consideradas'.",
            ),
            substitui: z.string().optional().describe(
                "Nota antiga do MESMO projeto que perde toda a validade com esta, como a busca a "
                + "devolve: 'decisoes/x.md'. Se só uma parte mudou, use `atualiza`.",
            ),
            atualiza: z.string().optional().describe(
                "Nota antiga do MESMO projeto que esta muda em parte: 'decisoes/x.md'. A antiga segue "
                + "ativa e passa a apontar para esta. Use quando a decisão contradiz ou ajusta outra.",
            ),
            revisar_em: z.string().optional().describe(
                "AAAA-MM-DD em que vale repensar a decisão. Só se ela for claramente provisória.",
            ),
        },
    },
    async ({ vault, title, content, substitui, atualiza, revisar_em }) => {
        if (substitui !== undefined && atualiza !== undefined) {
            return {
                content: [{ type: "text", text: "Use `substitui` ou `atualiza`, não os dois. Nada foi gravado." }],
                isError: true,
            };
        }
        const config = loadVaultConfig();
        const vaultConfig = config[vault];

        if (vaultConfig === undefined) {
            const available = Object.keys(config).join(", ");
            return {
                content: [{ type: "text", text: `Vault "${vault}" não existe. Disponíveis: ${available}.` }],
                isError: true,
            };
        }

        const relacao: Relacao | undefined = substitui !== undefined ? { nota: substitui, tipo: "substitui" }
            : atualiza !== undefined ? { nota: atualiza, tipo: "atualiza" }
            : undefined;
        // Conferir antes de gravar: corrigir o caminho e repetir criaria uma segunda nota.
        const problema = relacao === undefined ? null
            : isValidSlug(vault) ? problemaNaRelacao(vault, relacao)
            : "só funciona em projetos do vault central";
        if (problema !== null) {
            return { content: [{ type: "text", text: `Nada foi gravado: ${problema}.` }], isError: true };
        }

        const result = saveNote(vault, vaultConfig, title, content, {
            relacao,
            revisarEm: revisar_em,
        });

        if ("error" in result) {
            return { content: [{ type: "text", text: result.error }], isError: true };
        }

        // Indexa na hora: a nota precisa estar buscável no segundo seguinte, senão
        // registrar e consultar não formam um ciclo.
        let indexNote = "";
        try {
            const indexed = await indexar(vault, vaultConfig);
            if (indexed.failures.length > 0) {
                indexNote = ` A nota foi salva, mas ${indexed.failures.length} trecho(s) falharam `
                    + "na indexação — índice anterior preservado; rode `npm run ingest` quando o Ollama voltar.";
            } else {
                indexNote = ` Indexada (${indexed.computed} trechos novos).`;
            }
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            indexNote = ` A nota foi salva, mas a indexação falhou (${detail}) — `
                + "rode `npm run ingest` quando o Ollama voltar.";
        }

        const isProjectVault = isValidSlug(vault) && getProject(vault) !== null;
        const location = isProjectVault
            ? `projetos/${vault}/decisoes/${result.label}`
            : `${vault}/${result.label}`;

        return {
            content: [{
                type: "text",
                text: `Nota criada em ${location}.${indexNote}`
                    + (result.aviso !== undefined ? ` ⚠️ ${result.aviso}` : ""),
            }],
        };
    },
));

// Acima deste número de arquivos, a primeira indexação passa de alguns minutos e
// travaria a chamada da ferramenta. Nesse caso o vault é registrado e a indexação
// fica por conta do `npm run ingest`.
const INSTANT_INDEX_FILE_LIMIT = 30;

grupos.push((server, projetoDaSessao) => server.registerTool(
    "add_vault",
    {
        title: "Registrar projeto no segundo cérebro",
        description:
            "Registra um projeto no vault central do segundo cérebro "
            + "(projetos/<slug>/projeto.md e estado.md), criando seu vault de busca com "
            + "decisões gravadas em projetos/<slug>/decisoes/. Use quando o Heitor pedir "
            + "para 'adicionar este projeto', 'registrar no segundo cérebro' ou equivalente — "
            + "inclusive estando dentro de outro projeto. "
            + "Informe em `repo` o caminho da raiz do repositório e, opcionalmente, em "
            + "`fontes` as pastas extras de documentação a indexar junto (prefira a pasta "
            + "específica de documentação, ex.: <projeto>/docs, em vez da raiz quando houver "
            + "muitos arquivos gerados). "
            + "Esta ferramenta não altera nenhum arquivo do repositório do projeto (nem "
            + "CLAUDE.md): o contexto e a captura de sessão são feitos pelos hooks globais.",
        inputSchema: {
            name: z.string().describe(
                "Slug curto do projeto/vault, em minúsculas, números e hífens ([a-z0-9-]+). "
                + "É como o projeto será chamado nas buscas. Ex.: 'crianex'.",
            ),
            repo: z.string().describe(
                "Caminho absoluto ou com `~` da raiz do repositório do projeto.",
            ),
            fontes: z.array(z.string()).optional().describe(
                "Pastas extras de documentação a indexar junto (caminhos absolutos ou com `~`), "
                + "ex.: ['~/Projects/crianex/docs'].",
            ),
            nome: z.string().optional().describe(
                "Nome legível do projeto para exibição no vault (padrão: igual a `name`).",
            ),
            ritmo: z.string().optional().describe(
                "Ritmo esperado de trabalho: 'diario', 'semanal' (padrão), 'quinzenal', "
                + "'mensal' ou número inteiro positivo de dias.",
            ),
            reuniao: z.string().optional().describe(
                "Dia da semana de reunião recorrente, se houver (ex.: 'terça').",
            ),
        },
    },
    async ({ name, repo, fontes, nome, ritmo, reuniao }) => {
        if (!isValidSlug(name)) {
            return {
                content: [{
                    type: "text",
                    text: `Nome inválido: "${name}". Use apenas letras minúsculas, números e hífens ([a-z0-9-]+).`,
                }],
                isError: true,
            };
        }

        if (getProject(name) !== null) {
            return {
                content: [{
                    type: "text",
                    text: `O projeto "${name}" já está registrado no vault central (projetos/${name}/projeto.md).`,
                }],
                isError: true,
            };
        }

        const trimmedRepo = repo.trim();
        if (trimmedRepo.length === 0) {
            return {
                content: [{ type: "text", text: "Campo obrigatório \"repo\" não pode ser vazio." }],
                isError: true,
            };
        }

        const resolvedRepo = expandHome(trimmedRepo);
        if (!existsSync(resolvedRepo)) {
            return {
                content: [{
                    type: "text",
                    text: `Repositório não encontrado: "${resolvedRepo}". Informe o caminho de um diretório existente.`,
                }],
                isError: true,
            };
        }
        if (!statSync(resolvedRepo).isDirectory()) {
            return {
                content: [{
                    type: "text",
                    text: `Repositório inválido: "${resolvedRepo}" não é um diretório.`,
                }],
                isError: true,
            };
        }

        const normalizedFontes = fontes
            ?.map((source) => source.trim())
            .filter((source) => source.length > 0)
            .map((source) => expandHome(source));

        if (normalizedFontes !== undefined) {
            const missing = normalizedFontes.filter((source) => !existsSync(source));
            if (missing.length > 0) {
                return {
                    content: [{ type: "text", text: `Pasta(s) não encontrada(s): ${missing.join(", ")}` }],
                    isError: true,
                };
            }
            const notDirs = normalizedFontes.filter((source) => !statSync(source).isDirectory());
            if (notDirs.length > 0) {
                return {
                    content: [{
                        type: "text",
                        text: `Caminho(s) inválido(s) em fontes (não são diretórios): ${notDirs.join(", ")}`,
                    }],
                    isError: true,
                };
            }
        }

        let project;
        try {
            project = addProject({
                slug: name,
                repo: resolvedRepo,
                ...(nome !== undefined ? { nome } : {}),
                ...(normalizedFontes !== undefined && normalizedFontes.length > 0
                    ? { fontes: normalizedFontes }
                    : {}),
                ...(ritmo !== undefined ? { ritmo } : {}),
                ...(reuniao !== undefined ? { reuniao } : {}),
            });
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            return {
                content: [{ type: "text", text: `Erro ao registrar projeto "${name}": ${detail}` }],
                isError: true,
            };
        }

        const decisoesDir = join(projectDir(project.slug), "decisoes");
        mkdirSync(decisoesDir, { recursive: true });
        commitVault(`projeto: adiciona ${project.slug}`);

        const vaultConfig = loadVaultConfig()[project.slug];
        const lines = [
            `Projeto "${project.slug}" registrado no vault central (repo: ${project.repo}).`,
            `Decisões serão salvas em: ${decisoesDir}`,
        ];
        if (project.fontes !== undefined && project.fontes.length > 0) {
            lines.push(`Fontes extras indexadas: ${project.fontes.join(", ")}`);
        }

        if (vaultConfig !== undefined) {
            const files = listVaultFiles(project.slug, vaultConfig);
            lines.push(`Arquivos .md encontrados: ${files.length}.`);

            if (files.length <= INSTANT_INDEX_FILE_LIMIT) {
                try {
                    const result = await indexar(project.slug, vaultConfig);
                    if (result.failures.length > 0) {
                        lines.push(
                            `Indexação incompleta (${result.failures.length} trecho(s) falharam). `
                            + "Rode `npm run ingest` quando o Ollama estiver disponível.",
                        );
                    } else {
                        lines.push(
                            `Indexado: ${result.chunkCount} trechos em ${result.elapsedSeconds.toFixed(1)}s. `
                            + "Já pode fazer perguntas sobre este projeto.",
                        );
                    }
                } catch (error) {
                    const detail = error instanceof Error ? error.message : String(error);
                    lines.push(`A indexação falhou (${detail}). Rode \`npm run ingest\` no dev-second-brain.`);
                }
            } else {
                lines.push(
                    `São muitos arquivos para indexar agora (limite: ${INSTANT_INDEX_FILE_LIMIT}). `
                    + "Rode `npm run ingest` no diretório do dev-second-brain — pode levar alguns "
                    + "minutos na primeira vez. Depois disso, atualizações são automáticas.",
                );
            }
        }

        return { content: [{ type: "text", text: lines.join("\n") }] };
    },
));

/** Primeiras palavras do trecho, em uma linha só, para dar contexto sem inchar a saída. */
function excerpt(hit: SearchHit, maxChars = 150): string {
    // A primeira linha do texto guardado é "Fonte: <arquivo>", já mostrada no cabeçalho.
    const body = hit.text.split("\n").slice(1).join(" ").replace(/\s+/g, " ").trim();
    return body.length > maxChars ? `${body.slice(0, maxChars)}…` : body;
}

grupos.push((server, projetoDaSessao) => server.registerTool(
    "review_decisions",
    {
        title: "Revisar decisões antes de registrar",
        description:
            "Verifica, de uma vez só, quais decisões de uma conversa JÁ estão registradas "
            + "no segundo cérebro do Heitor. Use ao fechar uma sessão de trabalho — quando "
            + "ele sinalizar que está encerrando ou antes de um commit — passando em "
            + "`decisions` uma frase curta e autocontida por decisão tomada na conversa "
            + "(ex.: 'usar Redis para cache de sessão'), e NÃO um resumo do dia inteiro. "
            + "Para cada uma, devolve as notas existentes mais parecidas. "
            + "IMPORTANTE: a semelhança ordena os resultados entre si e não mede relevância "
            + "absoluta — LEIA os trechos e julgue você mesmo se a decisão já está coberta. "
            + "Depois, ofereça ao Heitor registrar apenas as que sobraram, uma chamada de "
            + "save_note por decisão — nunca uma nota só juntando várias.",
        inputSchema: {
            vault: z.string().describe(
                "Projeto ao qual as decisões pertencem. Use list_vaults se não souber o nome.",
            ),
            decisions: z.array(z.string()).min(1).max(MAX_DECISIONS).describe(
                "Uma frase curta por decisão candidata, autocontida o bastante para ser "
                + `buscada sozinha. Máximo ${MAX_DECISIONS}.`,
            ),
        },
    },
    async ({ vault, decisions }) => {
        const config = loadVaultConfig();
        if (config[vault] === undefined) {
            const available = Object.keys(config).join(", ");
            return {
                content: [{ type: "text", text: `Vault "${vault}" não existe. Disponíveis: ${available}.` }],
                isError: true,
            };
        }

        // Sem isto, uma nota salva minutos atrás ainda não estaria no índice e a decisão
        // apareceria como "nova" — justamente a duplicata que a ferramenta existe para evitar.
        const refresh = await refreshIfStale(vault);
        const searchable = getSearchable(vault);

        if (searchable.chunks.length === 0) {
            return {
                content: [{
                    type: "text",
                    text: `O vault "${vault}" ainda não tem nada indexado — todas as decisões `
                        + "são novas. Ofereça registrar cada uma com save_note.",
                }],
            };
        }

        let nearest: NearestNotesResult;
        try {
            nearest = await findNearestNotes(searchable, decisions);
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error);
            return {
                content: [{
                    type: "text",
                    text: `Erro ao revisar decisões: ${detail}`,
                }],
                isError: true,
            };
        }
        const { lexicalFallback } = nearest;

        const blocks = decisions.map((decision, index) => {
            if (lexicalFallback) {
                const neighbours = nearest.neighbours[index] ?? [];
                const lines = neighbours.length === 0
                    ? ["    (nenhuma nota com termos em comum no índice atual)"]
                    : neighbours.map(
                        (hit) => `    ${hit.source} (bm25 ${hit.bm25.toFixed(2)}, `
                            + `termos ${(hit.coverage * 100).toFixed(0)}%) — "${excerpt(hit)}"`,
                    );
                return [`[${index + 1}] ${decision}`, ...lines].join("\n");
            }

            const neighbours = nearest.neighbours[index] ?? [];
            const best = neighbours[0]?.cosine ?? 0;

            const lines = neighbours.map(
                (hit) => `    ${hit.source} (${hit.cosine.toFixed(3)}) — "${excerpt(hit)}"`,
            );

            // Mesmo critério do formatHits: sinaliza, nunca corta — e ACRESCENTA à lista
            // em vez de substituí-la. Medido: uma decisão comprovadamente ausente do
            // acervo ainda pontua ~0,52, acima do limiar. Ou seja, o aviso silenciado
            // não significa "está registrada"; só a leitura dos trechos decide isso.
            if (best < WEAK_SIMILARITY) {
                lines.push(
                    `    ⚠ semelhança fraca (melhor ${best.toFixed(3)}) — indício forte de `
                    + "que o assunto não existe no acervo",
                );
            }

            return [`[${index + 1}] ${decision}`, ...lines].join("\n");
        });

        const notices: string[] = [];
        if (lexicalFallback) {
            notices.push(SEMANTIC_FALLBACK_WARNING);
        }
        if (refresh.staleSkipped) {
            notices.push(
                `⚠ Reindexação automática ignorada (${refresh.reason ?? "falha ao atualizar"}): `
                + "usando o índice anterior sem apagá-lo.",
            );
        }

        const header = `${notices.length > 0 ? `${notices.join("\n")}\n\n` : ""}`
            + `Revisão de ${decisions.length} decisão(ões) no vault "${vault}" — `
            + "notas existentes mais próximas de cada uma.\n"
            + "⚠ A semelhança ORDENA, não julga. Um valor alto NÃO prova que a decisão já "
            + "está registrada: a busca sempre devolve o que tem de mais próximo, mesmo "
            + "quando nada trata do assunto. LEIA cada trecho e decida você. Só considere "
            + "coberta a decisão cujo trecho realmente diz a mesma coisa.\n";

        return { content: [{ type: "text", text: [header, ...blocks].join("\n\n") }] };
    },
));

type FormatHitsOptions = {
    lexicalFallback?: boolean;
    reindexNote?: string | undefined;
};

/** Formata os resultados como texto legível — é isso que entra no contexto do Claude. */
function formatHits(query: string, hits: SearchHit[], options: FormatHitsOptions = {}): string {
    const { lexicalFallback = false, reindexNote } = options;

    const notices: string[] = [];
    if (lexicalFallback) {
        notices.push(SEMANTIC_FALLBACK_WARNING);
    }
    if (reindexNote !== undefined) {
        notices.push(reindexNote);
    }
    const prefix = notices.length > 0 ? `${notices.join("\n")}\n\n` : "";

    if (lexicalFallback) {
        const emptyNote = hits.length === 0
            ? "\nNenhum trecho contém os termos da pergunta.\n"
            : "";

        const header = `${prefix}${hits.length} trechos mais próximos de "${query}"`
            + " (busca por palavra-chave — plano B):\n"
            + emptyNote;

        const blocks = hits.map((hit, position) => {
            // O texto guardado começa com a linha "Fonte: <arquivo>", redundante aqui.
            const body = hit.text.split("\n").slice(1).join("\n").trim();

            const date = hit.meta.date !== undefined ? `, ${hit.meta.date}` : "";

            // O aviso mais importante da saída: a nota existe, mas foi revista. Sem isto,
            // uma decisão revogada seria apresentada como se ainda valesse.
            const superseded = isSuperseded(hit.meta)
                ? `\n⚠️ DECISÃO REVISTA — esta nota foi substituída`
                    + `${hit.meta.supersededBy !== undefined ? ` por "${hit.meta.supersededBy}"` : ""}. `
                    + "Não a apresente como decisão vigente; diga que foi superada e, se útil, "
                    + "busque a nota que a substitui."
                : "";
            const wiki = updatedNotice(hit.meta) + wikiNotice(hit.meta);

            return `--- [${position + 1}] ${hit.vault}/${hit.source}${date} `
                + `(bm25 ${hit.bm25.toFixed(2)}, `
                + `termos em comum ${(hit.coverage * 100).toFixed(0)}%) ---${superseded}${wiki}\n${body}`;
        });

        return [header, ...blocks].join("\n");
    }

    const topCosine = hits[0]?.cosine ?? 0;

    const warning = topCosine < WEAK_SIMILARITY
        ? "\n⚠ Nenhum trecho teve semelhança alta. É provável que não exista registro "
            + "sobre isto — confira se os trechos abaixo realmente respondem antes de "
            + "usá-los, e prefira dizer que não encontrou a inventar uma resposta.\n"
        : "";

    const header = `${prefix}${hits.length} trechos mais próximos de "${query}"`
        + " (busca híbrida: semântica + palavra-chave):\n"
        + warning;

    const blocks = hits.map((hit, position) => {
        // O texto guardado começa com a linha "Fonte: <arquivo>", redundante aqui.
        const body = hit.text.split("\n").slice(1).join("\n").trim();

        const date = hit.meta.date !== undefined ? `, ${hit.meta.date}` : "";

        // O aviso mais importante da saída: a nota existe, mas foi revista. Sem isto,
        // uma decisão revogada seria apresentada como se ainda valesse.
        const superseded = isSuperseded(hit.meta)
            ? `\n⚠️ DECISÃO REVISTA — esta nota foi substituída`
                + `${hit.meta.supersededBy !== undefined ? ` por "${hit.meta.supersededBy}"` : ""}. `
                + "Não a apresente como decisão vigente; diga que foi superada e, se útil, "
                + "busque a nota que a substitui."
            : "";
        const wiki = updatedNotice(hit.meta) + wikiNotice(hit.meta);

        return `--- [${position + 1}] ${hit.vault}/${hit.source}${date} `
            + `(semelhança ${hit.cosine.toFixed(3)}, `
            + `termos em comum ${(hit.coverage * 100).toFixed(0)}%) ---${superseded}${wiki}\n${body}`;
    });

    return [header, ...blocks].join("\n");
}

/**
 * Aviso para trechos vindos de página de wiki. A síntese é gerada por LLM: serve
 * para visão geral, mas quem responde deve se apoiar nas notas que ela cita
 * ([[...]]), não apresentar o resumo como se fosse a decisão registrada.
 */
/** Mudou só em parte: a nota ainda vale, mas quem responde precisa ler a mais nova também. */
function updatedNotice(meta: NoteMeta): string {
    return meta.updatedBy === undefined ? "" : `\n⚠️ Atualizada em parte por "${meta.updatedBy}": `
        + "o que as duas dizem de diferente vale como está na mais nova. Leia-a antes de responder.";
}

/**
 * Bloco da página de wiki relacionada, anexado DEPOIS dos trechos das notas. Sem
 * página parecida o bastante (ver relatedWikiPage), não acrescenta nada.
 */
function formatWikiPage(hit: SearchHit | null): string {
    if (hit === null) {
        return "";
    }
    const body = hit.text.split("\n").slice(1).join("\n").trim();
    return `\n\n=== Visão geral relacionada (wiki) — ${hit.vault}/${hit.source} `
        + `(semelhança ${hit.cosine.toFixed(3)}) ===${wikiNotice(hit.meta)}\n${body}`;
}

function wikiNotice(meta: NoteMeta): string {
    return isWikiPage(meta)
        ? "\n[wiki] Síntese gerada a partir de outras notas. Use para visão geral e "
            + "cite as notas de origem indicadas nos links [[...]]."
        : "";
}
