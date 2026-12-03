// Copia o build para <BRAIN_HOME>/.obsidian/plugins/brain-painel e liga o plugin
// em community-plugins.json. Feche o Obsidian antes (ou recarregue o plugin depois).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = process.env.BRAIN_HOME ?? join(homedir(), "second-brain");
const obsidian = join(home, ".obsidian");
if (!existsSync(obsidian)) {
    console.error(`Não achei ${obsidian}. Abra o vault no Obsidian uma vez antes.`);
    process.exit(1);
}
const destino = join(obsidian, "plugins", "brain-painel");
mkdirSync(destino, { recursive: true });
for (const [de, para] of [["dist/main.js", "main.js"], ["manifest.json", "manifest.json"], ["dist/styles.css", "styles.css"]]) {
    copyFileSync(de, join(destino, para));
}
const listaPath = join(obsidian, "community-plugins.json");
const lista = existsSync(listaPath) ? JSON.parse(readFileSync(listaPath, "utf-8")) : [];
if (!lista.includes("brain-painel")) {
    lista.push("brain-painel");
    writeFileSync(listaPath, JSON.stringify(lista));
}
console.log(`Instalado em ${destino}`);
