// Pendência concluída não pode continuar aparecendo como compromisso.
//
// Roda no `brain hoje`, e não no momento de concluir, por três motivos: a pendência também pode ser
// marcada à mão no Obsidian; o Orca pode estar fechado; e tentar de novo é só esperar a próxima hora.
// Só apaga do Google o que o próprio brain criou, e só se título, dia e hora continuarem os mesmos e
// ninguém tiver sido convidado: evento que alguém mexeu passou a ser dessa pessoa.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { dataLocal } from "../datas.js";
import { fetchCalendarEvents, toLocalCalendarParts } from "./agenda.js";
import { orcaBin } from "./caixa.js";
import { withLockSync } from "./lock.js";
import { internalDir } from "./paths.js";
import { PENDENCIAS_LOCK_NAME, parsePendenciasDetalhadas, pendenciasPath } from "./pendencias.js";

export type EventoCriado = { ref: string; titulo: string; data: string; hora?: string | undefined };

const TIMEOUT_MS = 30_000;
const arquivo = (): string => join(internalDir(), "eventos-criados.json");
const chave = (titulo: string, data: string): string => `${data}|${titulo.replace(/\s+/g, " ").trim().toLowerCase()}`;

export function lerEventosCriados(): EventoCriado[] {
    try {
        const dados: unknown = JSON.parse(readFileSync(arquivo(), "utf-8"));
        return Array.isArray(dados) ? (dados as EventoCriado[]) : [];
    } catch {
        return [];
    }
}

function gravar(eventos: EventoCriado[]): void {
    mkdirSync(internalDir(), { recursive: true });
    writeFileSync(arquivo(), `${JSON.stringify(eventos, null, 2)}\n`, "utf-8");
}

/** Quem chama já segura a trava das pendências (caixa.ts). */
export function registrarEventoCriado(evento: EventoCriado): void {
    gravar([...lerEventosCriados().filter((e) => e.ref !== evento.ref), evento]);
}

/** Chaves (título + data) das pendências concluídas que não têm outra igual ainda aberta. */
function concluidas(): Set<string> {
    if (!existsSync(pendenciasPath())) {
        return new Set();
    }
    const { itens } = parsePendenciasDetalhadas(readFileSync(pendenciasPath(), "utf-8"), new Date());
    const comPrazo = itens.filter((i) => i.prazo !== null).map((i) => ({ k: chave(i.texto, i.prazo ?? ""), feito: i.feito }));
    const abertas = new Set(comPrazo.filter((i) => !i.feito).map((i) => i.k));
    return new Set(comPrazo.filter((i) => i.feito && !abertas.has(i.k)).map((i) => i.k));
}

/** Tira da lista os eventos que são pendências já concluídas. Só muda o que é mostrado. */
export function semConcluidas<T>(eventos: T[], ler: (e: T) => { titulo: string; data: string | null }): T[] {
    const feitas = concluidas();
    return eventos.filter((e) => {
        const { titulo, data } = ler(e);
        return data === null || !feitas.has(chave(titulo, data));
    });
}

/** Apaga do Google os eventos do brain cuja pendência foi concluída. Devolve quantos apagou. */
export function limparEventosConcluidos(agora = new Date()): number {
    const registrados = lerEventosCriados();
    const hoje = dataLocal(agora);
    const feitas = concluidas();
    const ficam: EventoCriado[] = [];
    let apagados = 0;

    for (const evento of registrados) {
        if (evento.data < hoje) {
            continue; // já passou: vira histórico na agenda, e o registro não serve mais
        }
        if (!feitas.has(chave(evento.titulo, evento.data))) {
            ficam.push(evento);
            continue;
        }
        const agenda = fetchCalendarEvents({ de: evento.data, ate: evento.data });
        if (!agenda.ok) {
            ficam.push(evento);
            continue;
        }
        const atual = agenda.events.find((e) => e.ref === evento.ref);
        const quando = atual === undefined ? null : toLocalCalendarParts(atual.start, atual.allDay);
        if (atual === undefined || quando === null
            || chave(atual.title, quando.date ?? "") !== chave(evento.titulo, evento.data)
            || (atual.allDay ? undefined : quando.time) !== evento.hora
            || (atual.convidados ?? 0) > 0) {
            continue; // sumiu ou foi mudado por alguém: não é mais nosso
        }
        try {
            execFileSync(orcaBin(), ["calendar", "delete", evento.ref, "--no-notify", "--json"], {
                stdio: ["ignore", "pipe", "pipe"],
                timeout: TIMEOUT_MS,
            });
            apagados += 1;
        } catch (error) {
            process.stderr.write(`[aviso] não apaguei "${evento.titulo}" da agenda: ${error instanceof Error ? error.message : String(error)}\n`);
            ficam.push(evento);
        }
    }
    if (ficam.length !== registrados.length) {
        // As consultas acima demoram: a caixa pode ter registrado outro evento nesse meio-tempo.
        const resolvidos = new Set(registrados.filter((e) => !ficam.includes(e)).map((e) => e.ref));
        withLockSync(PENDENCIAS_LOCK_NAME, () => gravar(lerEventosCriados().filter((e) => !resolvidos.has(e.ref))));
    }
    return apagados;
}
