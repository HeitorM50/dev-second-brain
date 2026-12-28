// Capa do Reel, para reconhecer o vídeo na lateral dias depois. Fica em .brain/, fora do
// git do vault. É só um apoio visual: sem rede ou sem yt-dlp, o card aparece sem ela.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expandHome, internalDir } from "./paths.js";

/** Caminho relativo ao vault, que é como o Obsidian abre o arquivo. */
export function capaDoReel(codigo: string): string {
    return existsSync(join(internalDir(), "capas", `${codigo}.jpg`)) ? `.brain/capas/${codigo}.jpg` : "";
}

/** Nunca rejeita: a avaliação não pode falhar por causa da imagem. */
export async function baixarCapa(codigo: string, url: string): Promise<void> {
    if (capaDoReel(codigo)) return;
    const pasta = join(internalDir(), "capas");
    mkdirSync(pasta, { recursive: true });
    const PATH = [process.env.PATH, expandHome("~/.local/bin")].filter(Boolean).join(delimiter);
    await new Promise<void>(resolve => {
        execFile(process.env.BRAIN_YTDLP_BIN?.trim() || "yt-dlp", [
            "--skip-download", "--write-thumbnail", "--convert-thumbnails", "jpg",
            "-o", join(pasta, `${codigo}.%(ext)s`), url,
        ], { timeout: 30_000, env: { ...process.env, PATH, GEMINI_API_KEY: undefined } }, () => resolve());
    });
}
