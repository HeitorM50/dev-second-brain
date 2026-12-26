// Registro local da saúde dos componentes do segundo cérebro.
//
// Cada execução (busca, revisão, reindexação) grava o último estado observado em
// `<BRAIN_HOME ou ~/second-brain>/.brain/saude.json`, para que um painel consiga
// mostrar falhas silenciosas (como o Ollama parado) sem depender de logs.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { withLockSync } from "./vault/lock.js";

export type ComponentHealth = {
    ok: boolean;
    detail?: string;
    at: string;
};

export type HealthSnapshot = Record<string, ComponentHealth>;

/** Caminho do arquivo de saúde: `<BRAIN_HOME ou ~/second-brain>/.brain/saude.json`. */
export function healthFile(): string {
    const envHome = process.env["BRAIN_HOME"]?.trim();
    const root = envHome !== undefined && envHome.length > 0
        ? envHome
        : join(homedir(), "second-brain");
    return join(root, ".brain", "saude.json");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Lê o snapshot atual de saúde. Devolve `{}` se não existir ou estiver ilegível. */
export function readHealth(): HealthSnapshot {
    const file = healthFile();
    if (!existsSync(file)) {
        return {};
    }

    try {
        const parsed = JSON.parse(readFileSync(file, "utf-8")) as unknown;
        if (!isPlainObject(parsed)) {
            return {};
        }

        const snapshot: HealthSnapshot = {};
        for (const [key, entry] of Object.entries(parsed)) {
            if (
                isPlainObject(entry)
                && typeof entry["ok"] === "boolean"
                && typeof entry["at"] === "string"
            ) {
                snapshot[key] = typeof entry["detail"] === "string"
                    ? { ok: entry["ok"], detail: entry["detail"], at: entry["at"] }
                    : { ok: entry["ok"], at: entry["at"] };
            }
        }
        return snapshot;
    } catch {
        return {};
    }
}

/**
 * Registra o estado mais recente de um componente, mesclando com o que já está no arquivo.
 * Nunca lança: erro de disco vai apenas para `console.error`, para nunca derrubar uma busca.
 */
export function recordHealth(component: string, ok: boolean, detail?: string): void {
    try {
        const file = healthFile();
        mkdirSync(dirname(file), { recursive: true });
        // Ao ligar o notebook, vários jobs registram ao mesmo tempo: sem trava, uma falha sumiria.
        withLockSync("saude", () => {
            const current = readHealth();
            const entry: ComponentHealth = detail !== undefined
                ? { ok, detail, at: new Date().toISOString() }
                : { ok, at: new Date().toISOString() };

            const merged: HealthSnapshot = {
                ...current,
                [component]: entry,
            };

            const tmp = `${file}.${process.pid}.tmp`;
            writeFileSync(tmp, `${JSON.stringify(merged, null, 2)}\n`, "utf-8");
            renameSync(tmp, file);
        }, { timeoutMs: 5_000 });
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`[dev-second-brain] falha ao gravar saúde de "${component}": ${message}`);
    }
}
