// Lógica pura da view To-do: tipos do contrato JSON do CLI `brain pendencias`,
// agrupamento, cálculo de idade e formatação de prazo.
// Sem `import "obsidian"` para rodar diretamente nos testes do Node.

export type ItemPendencia = {
    id: string;
    texto: string;
    feito: boolean;
    prazo: string | null;
    hora: string | null;
    criadaEm: string | null;
};

export type CategoriaPendencias = {
    nome: string;
    itens: ItemPendencia[];
};

export type RespostaListarPendencias = {
    categorias: CategoriaPendencias[];
};

export type RespostaAdicionarPendencia = {
    item: ItemPendencia;
};

export type RespostaConcluirPendencia = {
    item: ItemPendencia;
};

export type RespostaRemoverPendencia = {
    removido: string;
};

export type GrupoPendencias = {
    nome: string;
    total: number;
    itens: ItemPendencia[];
};

export type InfoPrazo = {
    rotulo: string;
    vencido: boolean;
    venceHoje: boolean;
};

export const CATEGORIA_PADRAO = "Pessoal";

const MS_POR_DIA = 86_400_000;
const REGEX_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Formata uma data local como "AAAA-MM-DD".
 * Evita `toISOString()` porque o fuso UTC pode virar o dia no fim da noite.
 */
export function hojeIso(agora: Date = new Date()): string {
    const ano = agora.getFullYear();
    const mes = String(agora.getMonth() + 1).padStart(2, "0");
    const dia = String(agora.getDate()).padStart(2, "0");
    return `${ano}-${mes}-${dia}`;
}

/**
 * Converte "AAAA-MM-DD" para timestamp UTC à meia-noite.
 * Usar UTC evita desvios de 1 hora em mudanças de horário de verão.
 */
function parsearDataIsoUtc(dataIso: string): { ano: number; mes: number; dia: number; ms: number } | null {
    const m = REGEX_DATA_ISO.exec(dataIso);
    if (!m) return null;
    const ano = Number(m[1]);
    const mes = Number(m[2]);
    const dia = Number(m[3]);
    const data = new Date(Date.UTC(ano, mes - 1, dia));
    // Rejeita datas impossíveis como 2026-02-30, que o Date ajustaria silenciosamente.
    if (data.getUTCFullYear() !== ano || data.getUTCMonth() + 1 !== mes || data.getUTCDate() !== dia) {
        return null;
    }
    return { ano, mes, dia, ms: data.getTime() };
}

/** Diferença inteira em dias (`paraIso - deIso`). Retorna `null` se alguma data for inválida. */
export function diferencaDiasIso(deIso: string, paraIso: string): number | null {
    const inicio = parsearDataIsoUtc(deIso);
    const fim = parsearDataIsoUtc(paraIso);
    if (!inicio || !fim) return null;
    return Math.round((fim.ms - inicio.ms) / MS_POR_DIA);
}

/**
 * Formata a idade de uma pendência a partir de `criadaEm`:
 * mesmo dia (ou futuro) → "hoje"; 1 dia → "1 d"; 3 dias → "3 d".
 */
export function formatarIdade(criadaEm: string | null, hoje: string): string | null {
    if (!criadaEm) return null;
    const dias = diferencaDiasIso(criadaEm, hoje);
    if (dias === null) return null;
    if (dias <= 0) return "hoje";
    return `${dias} d`;
}

/**
 * Formata o prazo para exibição (`📅 05/12` ou `📅 05/12 14:00`) e indica se está vencido.
 */
export function analisarPrazo(prazo: string | null, hora: string | null, hoje: string): InfoPrazo | null {
    if (!prazo) return null;
    const parsed = parsearDataIsoUtc(prazo);
    if (!parsed) return null;
    const diasAtePrazo = diferencaDiasIso(hoje, prazo);
    if (diasAtePrazo === null) return null;

    const dd = String(parsed.dia).padStart(2, "0");
    const mm = String(parsed.mes).padStart(2, "0");
    const horaLimpa = hora?.trim();
    const rotulo = horaLimpa ? `📅 ${dd}/${mm} ${horaLimpa}` : `📅 ${dd}/${mm}`;

    return {
        rotulo,
        vencido: diasAtePrazo < 0,
        venceHoje: diasAtePrazo === 0,
    };
}

/**
 * Agrupa as pendências preservando a ordem das categorias vinda do CLI.
 * Se a mesma categoria aparecer repetida, mescla seus itens na primeira ocorrência.
 */
export function agruparPendencias(
    categorias: CategoriaPendencias[],
    opcoes: { incluirVazias?: boolean } = {},
): GrupoPendencias[] {
    const porNome = new Map<string, GrupoPendencias>();
    for (const cat of categorias) {
        const nome = cat.nome.trim() || CATEGORIA_PADRAO;
        const existente = porNome.get(nome);
        if (existente) {
            existente.itens.push(...cat.itens);
            existente.total = existente.itens.length;
        } else {
            const itens = [...cat.itens];
            porNome.set(nome, { nome, total: itens.length, itens });
        }
    }
    const grupos = [...porNome.values()];
    return opcoes.incluirVazias ? grupos : grupos.filter((g) => g.total > 0);
}

/** Formata o cabeçalho da categoria no padrão `Pessoal · 4`. */
export function formatarCabecalhoCategoria(nome: string, total: number): string {
    return `${nome} · ${total}`;
}

/** Extrai nomes únicos de categorias existentes, garantindo "Pessoal" caso não haja nenhuma. */
export function extrairNomesCategorias(categorias: CategoriaPendencias[]): string[] {
    const vistos = new Set<string>();
    const resultado: string[] = [];
    for (const cat of categorias) {
        const nome = cat.nome.trim();
        if (nome && !vistos.has(nome)) {
            vistos.add(nome);
            resultado.push(nome);
        }
    }
    if (resultado.length === 0) {
        resultado.push(CATEGORIA_PADRAO);
    }
    return resultado;
}

/** Monta a lista de argumentos para `brain pendencias adicionar ... --json`. */
export function montarArgsAdicionar(entrada: {
    categoria: string;
    texto: string;
    prazo?: string | null;
    hora?: string | null;
}): string[] {
    const categoria = entrada.categoria.trim() || CATEGORIA_PADRAO;
    const texto = entrada.texto.trim();
    const args = ["pendencias", "adicionar", "--categoria", categoria, "--texto", texto];
    const prazo = entrada.prazo?.trim();
    if (prazo) {
        args.push("--prazo", prazo);
    }
    const hora = entrada.hora?.trim();
    if (hora) {
        args.push("--hora", hora);
    }
    args.push("--json");
    return args;
}
