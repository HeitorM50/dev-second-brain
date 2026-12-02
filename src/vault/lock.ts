import { mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { internalDir, isValidSlug } from "./paths.js";

export type LockOptions = {
    /** Quanto tempo esperar pela trava antes de desistir (padrão: 30 s). */
    timeoutMs?: number;
    /** Depois de quanto tempo uma trava existente é considerada abandonada (padrão: 10 min). */
    staleMs?: number;
};

export const LOCK_TIMEOUT_PADRAO_MS = 30_000;
export const LOCK_STALE_PADRAO_MS = 10 * 60_000;

const ESPERA_INICIAL_MS = 25;
const ESPERA_MAXIMA_MS = 400;

/** Diretório que representa a trava `nome`: `<BRAIN_HOME>/.brain/locks/<nome>`. */
export function lockDir(nome: string): string {
    if (!isValidSlug(nome)) {
        throw new Error(
            `Nome de trava inválido "${nome}": use apenas letras minúsculas, dígitos e hífen ([a-z0-9-]+).`,
        );
    }
    return join(internalDir(), "locks", nome);
}

function dormir(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Espera bloqueante, sem gastar CPU: Atomics.wait num buffer que ninguém notifica. */
function dormirSync(ms: number): void {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function codigoDoErro(error: unknown): string | undefined {
    return (error as NodeJS.ErrnoException).code;
}

/** Remove a trava se ela estiver parada há mais de `staleMs`. Devolve `true` se removeu. */
function removerSeAbandonada(dir: string, staleMs: number): boolean {
    let idade: number;
    try {
        idade = Date.now() - statSync(dir).mtimeMs;
    } catch (error) {
        // Sumiu entre o mkdir e o stat: quem segurava liberou, basta tentar de novo.
        return codigoDoErro(error) === "ENOENT";
    }
    if (idade <= staleMs) {
        return false;
    }

    // rename é atômico: se duas esperas detectarem a mesma trava abandonada, só uma vence.
    const descartada = `${dir}.abandonada.${process.pid}.${Date.now()}`;
    try {
        renameSync(dir, descartada);
    } catch {
        return true; // outra espera já a removeu; tentar o mkdir de novo
    }
    rmSync(descartada, { recursive: true, force: true });
    return true;
}

/**
 * Executa `fn` com exclusão mútua entre processos, usando um diretório de trava criado com
 * `mkdir` atômico (falha se já existe). Quem não consegue a trava espera com recuo crescente
 * até `timeoutMs` e então lança erro. Uma trava parada há mais de `staleMs` (processo que
 * morreu sem liberar) é tomada. A trava é sempre liberada, mesmo se `fn` lançar.
 */
export async function withLock<T>(
    nome: string,
    fn: () => T | Promise<T>,
    opts: LockOptions = {},
): Promise<T> {
    const timeoutMs = opts.timeoutMs ?? LOCK_TIMEOUT_PADRAO_MS;
    const staleMs = opts.staleMs ?? LOCK_STALE_PADRAO_MS;
    const dir = lockDir(nome);

    mkdirSync(join(internalDir(), "locks"), { recursive: true });

    const limite = Date.now() + timeoutMs;
    let espera = ESPERA_INICIAL_MS;

    while (true) {
        try {
            mkdirSync(dir);
            break;
        } catch (error) {
            if (codigoDoErro(error) !== "EEXIST") {
                throw error;
            }
        }

        if (removerSeAbandonada(dir, staleMs)) {
            continue;
        }

        if (Date.now() >= limite) {
            throw new Error(`Tempo esgotado esperando a trava "${nome}" (${timeoutMs} ms).`);
        }
        await dormir(Math.min(espera, Math.max(limite - Date.now(), 1)));
        espera = Math.min(espera * 2, ESPERA_MAXIMA_MS);
    }

    try {
        return await fn();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

/**
 * Versão síncrona de `withLock`, para código que precisa continuar síncrono (por exemplo,
 * `renderSection` e `commitVault`, usados por vários comandos). Mesma trava em disco, então
 * as duas versões se excluem mutuamente quando usam o mesmo nome. A espera bloqueia a thread.
 */
export function withLockSync<T>(nome: string, fn: () => T, opts: LockOptions = {}): T {
    const timeoutMs = opts.timeoutMs ?? LOCK_TIMEOUT_PADRAO_MS;
    const staleMs = opts.staleMs ?? LOCK_STALE_PADRAO_MS;
    const dir = lockDir(nome);

    mkdirSync(join(internalDir(), "locks"), { recursive: true });

    const limite = Date.now() + timeoutMs;
    let espera = ESPERA_INICIAL_MS;

    while (true) {
        try {
            mkdirSync(dir);
            break;
        } catch (error) {
            if (codigoDoErro(error) !== "EEXIST") {
                throw error;
            }
        }

        if (removerSeAbandonada(dir, staleMs)) {
            continue;
        }

        if (Date.now() >= limite) {
            throw new Error(`Tempo esgotado esperando a trava "${nome}" (${timeoutMs} ms).`);
        }
        dormirSync(Math.min(espera, Math.max(limite - Date.now(), 1)));
        espera = Math.min(espera * 2, ESPERA_MAXIMA_MS);
    }

    try {
        return fn();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
