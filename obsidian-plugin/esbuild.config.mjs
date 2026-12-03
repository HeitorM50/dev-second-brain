// Empacota src/main.ts em dist/main.js (CommonJS, formato que o Obsidian carrega)
// e junta styles/*.css em dist/styles.css. Cada peça do plugin tem o próprio .css,
// para que trabalhos em paralelo não editem o mesmo arquivo.
import esbuild from "esbuild";
import { builtinModules } from "node:module";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

mkdirSync("dist", { recursive: true });

await esbuild.build({
    entryPoints: ["src/main.ts"],
    bundle: true,
    format: "cjs",
    platform: "node",
    target: "es2022",
    outfile: "dist/main.js",
    // O Obsidian fornece estes módulos em tempo de execução.
    external: ["obsidian", "electron", "@codemirror/*", "@lezer/*", ...builtinModules, ...builtinModules.map((m) => `node:${m}`)],
    logLevel: "info",
});

const css = readdirSync("styles")
    .filter((f) => f.endsWith(".css"))
    .sort()
    .map((f) => `/* ${f} */\n${readFileSync(`styles/${f}`, "utf-8")}`)
    .join("\n");
writeFileSync("dist/styles.css", css);
console.log("dist/styles.css gerado");
