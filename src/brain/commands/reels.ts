// A automação da caixa precisa continuar mesmo quando os serviços externos
// falham. Avisos por arquivo ficam na Saúde e só falhas do lote saem com erro.
import { recordHealth } from "../../health.js";
import { analisarReels } from "../../vault/reels-analise.js";
import { decidirCard, implementarCard, listarCards, listarDestinos, reavaliarCard } from "../../vault/reels-cards.js";
import { avaliarReels } from "../../vault/reels-avaliacao.js";
import { listarPropostas, marcarProposta } from "../../vault/reels-propostas.js";
import { importarReels } from "../../vault/reels.js";

export const description = "Importa Reels, analisa vídeos com o Gemini (ou com o Claude, por frames e Whisper) e avalia dicas com o Claude.";

/** `brain reels propostas listar|concluir|descartar`: o que a lateral do Obsidian usa. */
function propostas(args: string[]): number {
    const json = args.includes("--json");
    const resto = args.filter((a) => a !== "--json");
    const [acao, flag, id] = resto;
    if (acao === "listar" && resto.length === 1) {
        const lista = listarPropostas();
        if (json) {
            process.stdout.write(`${JSON.stringify(lista)}\n`);
        } else {
            for (const p of lista.setup) process.stdout.write(`[${p.id}] ${p.tipo}: ${p.titulo}\n`);
            for (const p of lista.front) process.stdout.write(`[front-supremo] ${p.tipo}: ${p.titulo}\n`);
        }
        return 0;
    }
    if ((acao === "concluir" || acao === "descartar") && flag === "--id" && id && resto.length === 3) {
        marcarProposta(id, acao);
        process.stdout.write(json ? `${JSON.stringify({ ok: true, id })}\n` : `Proposta ${id}: ${acao}.\n`);
        return 0;
    }
    process.stderr.write("Uso: brain reels propostas listar|concluir --id <id>|descartar --id <id> [--json]\n");
    return 2;
}

/** `brain reels cards`, `decidir` e `implementar`: a lateral do Obsidian. */
function cards(args: string[]): number {
    const [comando, codigo, acao, ...sobra] = args.filter(a => a !== "--json");
    let resposta: unknown;
    if (comando === "cards" && !codigo) {
        resposta = { cards: listarCards(), destinos: listarDestinos() };
    } else if (comando === "implementar" && codigo && (!acao || (acao === "--em" && sobra.length === 1))) {
        resposta = { ok: true, ...implementarCard(codigo, sobra[0]) };
    } else if (comando === "decidir" && codigo && (acao === "concluir" || acao === "dispensar") && !sobra.length) {
        decidirCard(codigo, acao);
        resposta = { ok: true };
    } else {
        process.stderr.write("Uso: brain reels cards | implementar <codigo> [--em <destino>] | decidir <codigo> concluir|dispensar [--json]\n");
        return 2;
    }
    process.stdout.write(`${JSON.stringify(resposta, null, args.includes("--json") ? 0 : 2)}\n`);
    return 0;
}

/** `brain reels reavaliar <codigo> [--argumento=<texto>]`: o botão Discordo da lateral. */
async function reavaliar(args: string[]): Promise<number> {
    const PREFIXO = "--argumento=";
    const [codigo, argumento, ...sobra] = args.filter(a => a !== "--json");
    if (!codigo || codigo.startsWith("-") || sobra.length || (argumento !== undefined && !argumento.startsWith(PREFIXO))) {
        process.stderr.write("Uso: brain reels reavaliar <codigo> [--argumento=<texto>] [--json]\n");
        return 2;
    }
    const { veredito, resposta } = await reavaliarCard(codigo, argumento?.slice(PREFIXO.length));
    process.stdout.write(args.includes("--json") ? `${JSON.stringify({ ok: true, veredito, resposta })}\n`
        : `Reel ${codigo}: ${veredito}.${resposta && ` ${resposta}`}\n`);
    return 0;
}

export async function run(args: string[]): Promise<number> {
    const uso = "Uso: brain reels importar\n     brain reels analisar [--max N] (padrão: 2)\n"
        + "     brain reels avaliar [--max N] (padrão: 2)\n"
        + "     brain reels propostas listar|concluir --id <id>|descartar --id <id> [--json]\n"
        + "     brain reels cards | implementar <codigo> [--em <destino>] | decidir <codigo> concluir|dispensar [--json]\n"
        + "     brain reels reavaliar <codigo> [--argumento=<texto>] [--json]\n";
    if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
        process.stdout.write(uso);
        return 0;
    }
    if (args[0] === "propostas") {
        return propostas(args.slice(1));
    }
    if (args[0] === "reavaliar") {
        return reavaliar(args.slice(1));
    }
    if (["cards", "implementar", "decidir"].includes(args[0]!)) {
        return cards(args);
    }
    const etapa = args[0] === "analisar" ? analisarReels : args[0] === "avaliar" ? avaliarReels : undefined;
    const max = args.length === 1 ? 2 : Number(args[2]);
    const comMax = etapa && args.length === 3 && args[1] === "--max"
        && /^[1-9]\d*$/.test(args[2]!) && Number.isSafeInteger(max);
    if (!comMax && (args.length !== 1 || (!etapa && args[0] !== "importar"))) {
        process.stderr.write(uso);
        return 2;
    }
    try {
        const { resumo, avisos, ignorados } = etapa ? await etapa(max) : importarReels();
        for (const aviso of avisos) {
            process.stderr.write(`Aviso: ${aviso}\n`);
        }
        for (const ignorado of ignorados) {
            process.stderr.write(`Ignorado: ${ignorado}\n`);
        }
        process.stdout.write(`Reels: ${resumo}\n`);
        return 0;
    } catch (erro) {
        const componente = args[0] === "avaliar" ? "reels-avaliacao" : etapa ? "reels-analise" : "reels";
        recordHealth(componente, false, String(erro));
        throw erro;
    }
}
