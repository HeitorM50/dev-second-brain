import { montarFoco, type Foco } from "../../vault/foco.js";

export const description = "Mostra o foco: hoje com checklist, a semana e o que está em aberto.";

function resumoTexto(f: Foco): string {
    const linhas: string[] = [`Hoje (${f.hoje.data})`];
    for (const ev of f.hoje.eventos) {
        linhas.push(`- ${ev.inicio ?? "dia inteiro"} · ${ev.titulo}`);
        for (const item of ev.checklist) linhas.push(`    ${item.feito ? "☑" : "☐"} ${item.texto}`);
    }
    if (f.hoje.eventos.length === 0) linhas.push("- nada na agenda");
    if (f.semana.meta !== null) linhas.push("", `Semana: ${f.semana.meta.titulo}`);
    for (const r of f.aberto.roadmaps) {
        linhas.push(`Roadmap ${r.nome}: ${r.feitas} de ${r.total}${r.proximaReuniao ? ` · reunião ${r.proximaReuniao}` : ""}`);
    }
    for (const p of f.aberto.pendencias) linhas.push(`Pendência ${p.prazo}: ${p.texto}`);
    if (f.erro !== null) linhas.push("", `(agenda do cache: ${f.erro})`);
    return `${linhas.join("\n")}\n`;
}

// Sempre sai 0: sem Orca, o foco vem do cache com `erro` preenchido.
export async function run(args: string[]): Promise<number> {
    for (const arg of args) {
        if (!["--json", "--atualizar"].includes(arg)) {
            process.stderr.write(`Argumento desconhecido: "${arg}".\nUso: brain foco [--json] [--atualizar]\n`);
            return 2;
        }
    }
    // BRAIN_AGORA fixa o "agora" nos testes.
    const agoraEnv = process.env["BRAIN_AGORA"];
    const agora = agoraEnv !== undefined && agoraEnv.length > 0 ? new Date(agoraEnv) : new Date();
    const foco = montarFoco({ agora, forcar: args.includes("--atualizar") });
    process.stdout.write(args.includes("--json") ? `${JSON.stringify(foco)}\n` : resumoTexto(foco));
    return 0;
}
