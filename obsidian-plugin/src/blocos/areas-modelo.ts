export type AreaCard = {
    titulo: string;
    icone: string;
    markdown: string;
};

/** Lê cabeçalhos "Nome | icone" e acumula o conteúdo até a próxima linha vazia. */
export function interpretarAreas(conteudo: string): AreaCard[] {
    const cards: AreaCard[] = [];
    let atual: AreaCard | undefined;
    let linhas: string[] = [];

    const salvarAtual = (): void => {
        if (!atual) return;
        cards.push({ ...atual, markdown: linhas.join("\n").trim() });
        atual = undefined;
        linhas = [];
    };

    for (const linha of conteudo.split(/\r?\n/)) {
        if (!linha.trim()) {
            salvarAtual();
            continue;
        }

        if (!atual) {
            const separador = linha.indexOf("|");
            if (separador < 0) continue;
            const titulo = linha.slice(0, separador).trim();
            const icone = linha.slice(separador + 1).trim();
            if (!titulo || !icone) continue;
            atual = { titulo, icone, markdown: "" };
            continue;
        }

        linhas.push(linha);
    }

    salvarAtual();
    return cards;
}
