import { readHealth, recordHealth } from "../../health.js";
import { contarLeituras } from "../../leituras.js";
import {
    conferirInterno, internoConhecido, repararInterno, varrerInterno, type Invalido,
} from "../../vault/estado-interno.js";
import { run as atualizarPainel } from "./painel.js";

export const description = "Mostra a Saúde; `registrar` grava o resultado de um job; `reparar` conserta JSON inválido de .brain/.";

const COMPONENTE = /^[a-z0-9-]+$/;
const MAX_DETALHE = 300;

function printUsage(stream: NodeJS.WriteStream): void {
    stream.write("Uso: brain saude   (situação de cada componente e buscas em 30 dias)\n"
        + "     brain saude registrar <componente> <ok|falha> [detalhe]\n"
        + "     brain saude reparar [<arquivo>]              (só mostra o que está inválido em .brain/)\n"
        + "     brain saude reparar <arquivo> --confirmar    (guarda uma cópia e conserta)\n");
}

/**
 * O detalhe pode trazer a saída de um programa qualquer e vai parar no Início.md: vira uma
 * linha só e perde os delimitadores de comentário, que marcam onde cada seção do painel acaba.
 */
function limparDetalhe(texto: string): string {
    return texto.replace(/<!--|-->/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_DETALHE);
}

const MAX_CHAVES = 20;

function oQueSeSalva({ salvos, completo, remover }: Invalido): string {
    const total = typeof salvos === "number" ? salvos : salvos.length;
    if (remover) {
        return "nada; o arquivo sai da pasta";
    }
    if (total === 0) {
        return completo ? "o arquivo já estava vazio por dentro" : "nada; o arquivo recomeça vazio";
    }
    if (typeof salvos === "number") {
        return `${total} ${total === 1 ? "item" : "itens"}`;
    }
    // O nome da chave vem de um arquivo quebrado: sem caracteres de controle no terminal.
    const nomes = salvos.slice(0, MAX_CHAVES).map((c) => c.replace(/\p{Cc}/gu, "?").slice(0, 80));
    const resto = total > MAX_CHAVES ? ` e mais ${total - MAX_CHAVES}` : "";
    return `${total} ${total === 1 ? "chave" : "chaves"}: ${nomes.join(", ")}${resto}`;
}

function descrever(item: Invalido): string {
    const linhas = [
        `.brain/${item.nome}: ${item.erro}`,
        `  salva:     ${oQueSeSalva(item)}`,
        `  descarta:  ${item.bytesDescartados} de ${item.bytes} bytes${item.completo ? " (sobra depois do fim; nenhum dado)" : ""}`,
    ];
    if (!item.completo) {
        linhas.push(`  se perder: ${item.perda}. Pode haver cópia boa no backup diário do Dropbox.`);
    }
    linhas.push(item.conhecido
        ? `  consertar: brain saude reparar ${item.nome} --confirmar`
        : "  consertar: só à mão; não conheço este arquivo e não sei quem mais grava nele");
    return `${linhas.join("\n")}\n`;
}

/** Sem `--confirmar` só lê. Valores nunca aparecem: há e-mail e texto pessoal nestes arquivos. */
function reparar(args: string[]): number {
    const nomes = args.filter((a) => a !== "--confirmar").map((a) => a.replace(/^\.brain\//, ""));
    const confirmar = args.includes("--confirmar");
    const [nome] = nomes;
    if (nomes.length > 1 || nome?.startsWith("-") === true || (confirmar && nome === undefined)) {
        printUsage(process.stderr);
        return 2;
    }

    if (!confirmar) {
        const invalidos = varrerInterno().filter((i) => nome === undefined || i.nome === nome);
        if (invalidos.length === 0 && nome !== undefined && !internoConhecido(nome)) {
            process.stderr.write(`"${nome}" não é um arquivo de estado conhecido.\n`);
            return 2;
        }
        process.stdout.write(invalidos.length === 0
            ? "Nada a reparar: todos os JSON conferidos em .brain/ são válidos.\n"
            : `${invalidos.map(descrever).join("\n")}\nNada foi alterado.\n`);
        return 0;
    }

    const resultado = repararInterno(nome ?? "");
    if (!resultado.feito) {
        if (resultado.motivo === "desconhecido") {
            process.stderr.write(`"${nome}" não é um arquivo de estado conhecido; não mexi.\n`);
            return 2;
        }
        process.stdout.write(`Nada a reparar em .brain/${nome}: não existe ou já está válido.\n`);
        return 0;
    }
    process.stdout.write(`Consertado: .brain/${nome}\n`
        + `  salvou:    ${oQueSeSalva(resultado.antes)}\n`
        + `  descartou: ${resultado.antes.bytesDescartados} de ${resultado.antes.bytes} bytes\n`
        + `  original:  .brain/${resultado.copia}\n`);
    return 0;
}

export async function run(args: string[]): Promise<number> {
    if (args.includes("--help") || args.includes("-h")) {
        printUsage(process.stdout);
        return 0;
    }

    if (args.length === 0) {
        const invalidos = conferirInterno();
        for (const [nome, { ok, at, detail }] of Object.entries(readHealth())) {
            process.stdout.write(`${ok ? "ok   " : "FALHA"} ${nome} (${at})${detail !== undefined ? ` — ${detail}` : ""}\n`);
        }
        for (const { nome, erro } of invalidos) {
            process.stdout.write(`INVÁLIDO .brain/${nome} — ${erro}. Veja: brain saude reparar ${nome}\n`);
        }
        process.stdout.write(`Buscas nas notas em 30 dias: ${contarLeituras()}\n`);
        return 0;
    }

    if (args[0] === "reparar") {
        return reparar(args.slice(1));
    }

    const [acao, componente, status, ...resto] = args;
    if (
        acao !== "registrar"
        || componente === undefined || !COMPONENTE.test(componente)
        || (status !== "ok" && status !== "falha")
    ) {
        printUsage(process.stderr);
        return 2;
    }

    const ok = status === "ok";
    const estavaOk = readHealth()[componente]?.ok ?? true;
    const detalhe = limparDetalhe(resto.join(" "));
    recordHealth(componente, ok, detalhe.length > 0 ? detalhe : undefined);

    // O painel completo só roda às 07:00. Quando o semáforo MUDA de cor, atualiza na hora:
    // a falha das 20h aparece às 20h, e o conserto também. Sem mudança, não gera commit à toa.
    if (estavaOk !== ok) {
        return atualizarPainel([]);
    }
    return 0;
}
