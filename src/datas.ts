/**
 * Data no formato `AAAA-MM-DD`, no fuso da máquina. Não usar `toISOString()` para isto:
 * ele devolve UTC, e em Brasília todo dia depois das 21h já sairia com a data de amanhã.
 */
export function dataLocal(date: Date = new Date()): string {
    const ano = String(date.getFullYear()).padStart(4, "0");
    const mes = String(date.getMonth() + 1).padStart(2, "0");
    const dia = String(date.getDate()).padStart(2, "0");
    return `${ano}-${mes}-${dia}`;
}
