// Lógica pura da view Agenda: tipos do contrato JSON do CLI `brain agenda`,
// geração da grade mensal (Seg→Dom), navegação de meses e formatação de eventos.
// Sem `import "obsidian"` para rodar diretamente nos testes do Node.

export type OrigemAgenda = "orca" | "cache" | "indisponivel";

export type EventoAgenda = {
    data: string;
    inicio: string | null;
    fim: string | null;
    diaInteiro: boolean;
    titulo: string;
    local: string | null;
};

export type RespostaAgenda = {
    origem: OrigemAgenda;
    atualizadoEm: string | null;
    erro: string | null;
    eventos: EventoAgenda[];
};

export type CelulaDia = {
    /** Data completa no formato "AAAA-MM-DD". */
    data: string;
    /** Número do dia no mês (1..31). */
    dia: number;
    /** `false` para dias de preenchimento do mês anterior ou seguinte. */
    noMesAtual: boolean;
    ehHoje: boolean;
    temEvento: boolean;
};

export type SeloOrigem = {
    rotulo: string;
    classe: "cache" | "indisponivel";
    detalhe: string;
};

export const DIAS_SEMANA_CURTOS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"] as const;

const NOMES_MESES = [
    "Janeiro",
    "Fevereiro",
    "Março",
    "Abril",
    "Maio",
    "Junho",
    "Julho",
    "Agosto",
    "Setembro",
    "Outubro",
    "Novembro",
    "Dezembro",
] as const;

const NOMES_SEMANA_DOM_SAB = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"] as const;

/** Formata `(ano, mes 1..12, dia 1..31)` como `"AAAA-MM-DD"`. */
export function formatarDataIso(ano: number, mes: number, dia: number): string {
    const a = String(ano).padStart(4, "0");
    const m = String(mes).padStart(2, "0");
    const d = String(dia).padStart(2, "0");
    return `${a}-${m}-${d}`;
}

/** Número de dias de um mês (mes = 1..12), lidando com anos bissextos. */
export function diasNoMes(ano: number, mes: number): number {
    // Dia 0 do mês seguinte em Date.UTC equivale ao último dia do mês pedido.
    return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

/** Intervalo `[de, ate]` do primeiro ao último dia do mês (mes = 1..12). */
export function intervaloDoMes(ano: number, mes: number): { de: string; ate: string } {
    return {
        de: formatarDataIso(ano, mes, 1),
        ate: formatarDataIso(ano, mes, diasNoMes(ano, mes)),
    };
}

/** Avança ou retrocede `delta` meses, ajustando o ano quando necessário. */
export function deslocarMes(ano: number, mes: number, delta: number): { ano: number; mes: number } {
    const indice = ano * 12 + (mes - 1) + delta;
    const novoAno = Math.floor(indice / 12);
    const novoMes = ((indice % 12) + 12) % 12 + 1;
    return { ano: novoAno, mes: novoMes };
}

/**
 * Gera a grade de um mês com semanas de Segunda a Domingo.
 * Sempre retorna um múltiplo de 7 células (28, 35 ou 42), preenchendo o início e o fim
 * com os dias adjacentes dos meses vizinhos.
 */
export function gerarGradeMes(
    ano: number,
    mes: number,
    hojeIso: string,
    diasComEvento: ReadonlySet<string> = new Set(),
): CelulaDia[] {
    const primeiroDiaSemanaUtc = new Date(Date.UTC(ano, mes - 1, 1)).getUTCDay();
    // getUTCDay(): 0=Dom..6=Sáb → converte para 0=Seg..6=Dom.
    const offsetInicio = (primeiroDiaSemanaUtc + 6) % 7;
    const totalDiasMes = diasNoMes(ano, mes);
    const totalCelulas = Math.ceil((offsetInicio + totalDiasMes) / 7) * 7;

    const anterior = deslocarMes(ano, mes, -1);
    const totalDiasAnterior = diasNoMes(anterior.ano, anterior.mes);
    const proximo = deslocarMes(ano, mes, 1);

    const celulas: CelulaDia[] = [];
    for (let i = 0; i < totalCelulas; i++) {
        let celAno = ano;
        let celMes = mes;
        let celDia: number;
        let noMesAtual = true;

        if (i < offsetInicio) {
            celAno = anterior.ano;
            celMes = anterior.mes;
            celDia = totalDiasAnterior - offsetInicio + 1 + i;
            noMesAtual = false;
        } else if (i >= offsetInicio + totalDiasMes) {
            celAno = proximo.ano;
            celMes = proximo.mes;
            celDia = i - (offsetInicio + totalDiasMes) + 1;
            noMesAtual = false;
        } else {
            celDia = i - offsetInicio + 1;
        }

        const data = formatarDataIso(celAno, celMes, celDia);
        celulas.push({
            data,
            dia: celDia,
            noMesAtual,
            ehHoje: data === hojeIso,
            temEvento: diasComEvento.has(data),
        });
    }

    return celulas;
}

/** Agrupa eventos por data ("AAAA-MM-DD") ordenando dia inteiro primeiro e depois por horário de início. */
export function agruparEventosPorDia(eventos: EventoAgenda[]): Map<string, EventoAgenda[]> {
    const mapa = new Map<string, EventoAgenda[]>();
    for (const ev of eventos) {
        const lista = mapa.get(ev.data);
        if (lista) {
            lista.push(ev);
        } else {
            mapa.set(ev.data, [ev]);
        }
    }
    for (const lista of mapa.values()) {
        lista.sort((a, b) => {
            if (a.diaInteiro !== b.diaInteiro) {
                return a.diaInteiro ? -1 : 1;
            }
            const inicioA = a.inicio ?? "";
            const inicioB = b.inicio ?? "";
            if (inicioA !== inicioB) {
                return inicioA.localeCompare(inicioB);
            }
            return a.titulo.localeCompare(b.titulo, "pt-BR");
        });
    }
    return mapa;
}

/** Formata o cabeçalho do mês, ex.: `"Dezembro 2026"`. */
export function formatarTituloMes(ano: number, mes: number): string {
    const nome = NOMES_MESES[mes - 1] ?? String(mes);
    return `${nome} ${ano}`;
}

/** Formata um dia ISO para o subtítulo da lista de eventos, ex.: `"Qui, 03/12"`. */
export function formatarCabecalhoDia(dataIso: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dataIso);
    if (!m) return dataIso;
    const ano = Number(m[1]);
    const mes = Number(m[2]);
    const dia = Number(m[3]);
    const semana = NOMES_SEMANA_DOM_SAB[new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay()] ?? "";
    return `${semana}, ${m[3]}/${m[2]}`;
}

/** Formata a linha principal de um evento no padrão `08:00 · Título` (ou `Dia inteiro · Título`). */
export function formatarLinhaEvento(evento: EventoAgenda): string {
    if (evento.diaInteiro) {
        return `Dia inteiro · ${evento.titulo}`;
    }
    const inicio = evento.inicio?.trim();
    if (inicio) {
        return `${inicio} · ${evento.titulo}`;
    }
    return evento.titulo;
}

/** Caminho relativo no vault da nota diária (`diario/AAAA-MM-DD.md`). */
export function caminhoNotaDiaria(dataIso: string): string {
    return `diario/${dataIso}.md`;
}

/** Descreve o selo discreto exibido quando a agenda vem de `cache` ou está `indisponivel`. */
export function descreverOrigem(resposta: Pick<RespostaAgenda, "origem" | "atualizadoEm" | "erro">): SeloOrigem | null {
    if (resposta.origem === "orca") {
        return null;
    }
    if (resposta.origem === "cache") {
        const detalhe = resposta.erro
            ? `Dados em cache (${resposta.erro})`
            : resposta.atualizadoEm
              ? `Dados em cache (atualizado em ${resposta.atualizadoEm})`
              : "Dados em cache";
        return { rotulo: "Cache", classe: "cache", detalhe };
    }
    return {
        rotulo: "Indisponível",
        classe: "indisponivel",
        detalhe: resposta.erro ?? "Agenda indisponível no momento.",
    };
}
