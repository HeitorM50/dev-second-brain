// Parser mínimo de frontmatter YAML para arquivos do vault (ex.: projeto.md).
// Suporta pares chave: valor, comentários em linha inteira ou inline (` # ...`),
// aspas simples/duplas e listas inline `[a, b]`.

const FRONTMATTER_BLOCK = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

export type FrontmatterValue = string | string[];

export type ParsedFrontmatter = {
    fields: Record<string, FrontmatterValue>;
    body: string;
};

/** Remove comentários inline (` # ...`) fora de aspas e retira aspas envolventes. */
function stripInlineComment(raw: string): string {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return "";
    }

    const first = trimmed[0];
    if (first === '"' || first === "'") {
        let escaped = false;
        for (let i = 1; i < trimmed.length; i++) {
            const ch = trimmed[i];
            if (first === '"' && ch === "\\" && !escaped) {
                escaped = true;
                continue;
            }
            if (ch === first && !escaped) {
                return trimmed.slice(0, i + 1);
            }
            escaped = false;
        }
        return trimmed;
    }

    let inSingle = false;
    let inDouble = false;
    for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === "'" && !inDouble) {
            inSingle = !inSingle;
        } else if (ch === '"' && !inSingle) {
            inDouble = !inDouble;
        } else if (ch === "#" && !inSingle && !inDouble) {
            if (i === 0 || /\s/.test(trimmed[i - 1] ?? "")) {
                return trimmed.slice(0, i).trimEnd();
            }
        }
    }
    return trimmed;
}

function unquote(value: string): string {
    if (value.length >= 2) {
        const first = value[0];
        const last = value[value.length - 1];
        if (first === '"' && last === '"') {
            return value.slice(1, -1).replace(/\\(["\\])/g, "$1");
        }
        if (first === "'" && last === "'") {
            return value.slice(1, -1).replace(/''/g, "'");
        }
    }
    return value;
}

function parseRawValue(raw: string): FrontmatterValue {
    const cleaned = stripInlineComment(raw);

    if (cleaned.startsWith("[") && cleaned.endsWith("]")) {
        const inner = cleaned.slice(1, -1).trim();
        if (inner.length === 0) {
            return [];
        }
        return inner
            .split(",")
            .map((item) => unquote(item.trim()))
            .filter((item) => item.length > 0);
    }

    return unquote(cleaned);
}

/** Separa o frontmatter YAML (chave → valor) do corpo markdown. */
export function parseVaultFrontmatter(content: string): ParsedFrontmatter {
    const match = FRONTMATTER_BLOCK.exec(content);
    if (match === null || match[1] === undefined) {
        return { fields: {}, body: content };
    }

    const fields: Record<string, FrontmatterValue> = {};

    for (const line of match[1].split(/\r?\n/)) {
        const trimmedLine = line.trim();
        if (trimmedLine.length === 0 || trimmedLine.startsWith("#")) {
            continue;
        }

        const sepIdx = line.indexOf(":");
        if (sepIdx === -1) {
            continue;
        }

        const key = line.slice(0, sepIdx).trim().toLowerCase();
        if (key.length === 0) {
            continue;
        }

        fields[key] = parseRawValue(line.slice(sepIdx + 1));
    }

    return { fields, body: content.slice(match[0].length) };
}

/** Formata um valor escalar de forma segura para uma linha YAML. */
export function formatYamlScalar(value: string): string {
    if (
        value.length === 0 ||
        /^\s|\s$/.test(value) ||
        /[:#[\]{}&*!|>'"%@`]/.test(value) ||
        /^(true|false|null|~)$/i.test(value)
    ) {
        return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    }
    return value;
}
