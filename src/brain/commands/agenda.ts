import { semConcluidas } from "../../vault/agenda-concluidas.js";
import { consultarAgenda, defaultAgendaRange } from "../../vault/agenda.js";
import { isValidIsoDate } from "../../vault/pendencias.js";

export const description = "Consulta eventos do Google Calendar (via Orca) com cache local em .brain/.";

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write(
        [
            "Uso:",
            "  brain agenda [--json] [--de AAAA-MM-DD] [--ate AAAA-MM-DD]",
            "",
        ].join("\n"),
    );
}

const KNOWN_FLAGS = new Set(["--json", "--de", "--ate", "--help", "-h"]);

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    let asJson = false;
    let de: string | undefined;
    let ate: string | undefined;

    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === undefined) {
            continue;
        }
        if (arg === "--json") {
            asJson = true;
            continue;
        }
        if (!arg.startsWith("--")) {
            process.stderr.write(`Argumento inesperado em "agenda": "${arg}".\n`);
            printUsage(process.stderr);
            return 2;
        }

        const eq = arg.indexOf("=");
        const flag = eq === -1 ? arg : arg.slice(0, eq);
        if (flag !== "--de" && flag !== "--ate") {
            process.stderr.write(`Flag desconhecida em "agenda": "${flag}".\n`);
            printUsage(process.stderr);
            return 2;
        }

        let value: string;
        if (eq !== -1) {
            value = arg.slice(eq + 1);
        } else {
            const next = args[i + 1];
            if (next === undefined || KNOWN_FLAGS.has(next)) {
                process.stderr.write(`Flag "${flag}" exige uma data AAAA-MM-DD.\n`);
                printUsage(process.stderr);
                return 2;
            }
            value = next;
            i++;
        }

        const clean = value.trim();
        if (!isValidIsoDate(clean)) {
            process.stderr.write(`Data inválida para ${flag}: "${clean}" (use AAAA-MM-DD).\n`);
            printUsage(process.stderr);
            return 2;
        }

        if (flag === "--de") {
            de = clean;
        } else {
            ate = clean;
        }
    }

    const agora = new Date();
    const padrao = defaultAgendaRange(agora);
    const resolvedDe = de ?? padrao.de;
    const resolvedAte = ate ?? padrao.ate;

    if (resolvedDe > resolvedAte) {
        process.stderr.write(
            `Intervalo inválido: --de (${resolvedDe}) não pode ser posterior a --ate (${resolvedAte}).\n`,
        );
        printUsage(process.stderr);
        return 2;
    }

    const consulta = consultarAgenda({ de: resolvedDe, ate: resolvedAte, agora });
    const resposta = { ...consulta, eventos: semConcluidas(consulta.eventos, (e) => e) };

    if (asJson) {
        process.stdout.write(`${JSON.stringify(resposta, null, 2)}\n`);
        return 0;
    }

    if (resposta.origem === "indisponivel") {
        process.stdout.write(`Agenda indisponível: ${resposta.erro ?? "erro desconhecido"}.\n`);
        return 0;
    }

    if (resposta.origem === "cache") {
        process.stdout.write(
            `Agenda em cache (atualizado em ${resposta.atualizadoEm ?? "?"}; Orca indisponível: ${resposta.erro ?? "?"}).\n`,
        );
    }

    if (resposta.eventos.length === 0) {
        process.stdout.write(`Nenhum evento entre ${resolvedDe} e ${resolvedAte}.\n`);
        return 0;
    }

    for (const ev of resposta.eventos) {
        const horario = ev.diaInteiro
            ? "dia inteiro"
            : ev.inicio !== null && ev.fim !== null
                ? `${ev.inicio}–${ev.fim}`
                : (ev.inicio ?? "");
        const local = ev.local !== null ? ` (${ev.local})` : "";
        process.stdout.write(`- ${ev.data} · ${horario} · ${ev.titulo}${local}\n`);
    }
    return 0;
}
