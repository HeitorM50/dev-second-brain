// A fala do Reel, transcrita na própria máquina: o Claude vê imagens, mas não ouve.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FalhaReel } from "./reels-claude.js";

const SCRIPT = join(import.meta.dirname, "../../scripts/transcrever.py");
// Limita o tempo de CPU em vídeos longos: 4 min de áudio levam cerca de 90 s.
const MAX_SEGUNDOS = 240;

/** Roda um programa local e devolve a saída. O nome do binário pode ser trocado por variável. */
export function executar(variavel: string, padrao: string, args: string[], timeout: number): string {
    return execFileSync(process.env[variavel]?.trim() || padrao, args, {
        encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout, killSignal: "SIGKILL",
        env: { ...process.env, GEMINI_API_KEY: undefined },
    });
}

/** Devolve a fala, ou string vazia se o vídeo não tem áudio ou ninguém fala nele. */
export function transcrever(video: string, pasta: string): string {
    const python = process.env.BRAIN_WHISPER_PYTHON?.trim()
        || join(homedir(), ".local/share/second-brain/whisper/bin/python");
    if (!existsSync(python)) throw new FalhaReel("Whisper não instalado");
    try {
        const faixas = executar("BRAIN_FFPROBE_BIN", "ffprobe",
            ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", video], 10_000);
        if (!faixas.trim()) return "";
        const audio = join(pasta, "audio.pcm");
        executar("BRAIN_FFMPEG_BIN", "ffmpeg", [
            "-v", "error", "-y", "-i", video, "-vn", "-t", String(MAX_SEGUNDOS),
            "-ac", "1", "-ar", "16000", "-f", "s16le", audio,
        ], 20_000);
        const modelo = process.env.BRAIN_WHISPER_MODEL?.trim() || "small";
        const { texto } = JSON.parse(executar("BRAIN_WHISPER_PYTHON", python, ["-I", SCRIPT, audio, modelo], 100_000));
        if (typeof texto !== "string") throw new Error();
        return texto.trim();
    } catch {
        throw new FalhaReel("falha ao transcrever o áudio");
    }
}
