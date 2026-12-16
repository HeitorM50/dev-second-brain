import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { pastaIgnorada, repoPrincipal, slugDoRepo } from "../src/vault/repo-git.js";

describe("repo de uma pasta de sessão", () => {
    let home: string;
    const homeOriginal = process.env["HOME"];

    beforeEach(() => {
        // homedir() lê $HOME no Linux: o teste monta um ~ falso.
        home = mkdtempSync(join(tmpdir(), "brain-home-"));
        process.env["HOME"] = home;
    });

    afterEach(() => {
        process.env["HOME"] = homeOriginal;
        rmSync(home, { recursive: true, force: true });
    });

    it("worktree do Orca já apagado aponta para o repo em ~/Projects ou ~/orca/projects", () => {
        mkdirSync(join(home, "Projects", "HackBrasil - HumanoBIll", ".git"), { recursive: true });
        mkdirSync(join(home, "orca", "projects", "loja", ".git"), { recursive: true });

        assert.equal(
            repoPrincipal(join(home, "orca", "workspaces", "HackBrasil - HumanoBIll", "fix-overflow")),
            join(home, "Projects", "HackBrasil - HumanoBIll"),
        );
        assert.equal(
            repoPrincipal(join(home, "orca", "workspaces", "loja", "e2e")),
            join(home, "orca", "projects", "loja"),
        );
        // Repo que também sumiu: nada a fazer.
        assert.equal(repoPrincipal(join(home, "orca", "workspaces", "apagado", "x")), null);
        // Pasta inexistente fora do padrão do Orca: nada.
        assert.equal(repoPrincipal(join(home, "Projects", "SpaceJam")), null);
    });

    it("pasta existente sem git não é repo", () => {
        mkdirSync(join(home, "Projects"), { recursive: true });
        assert.equal(repoPrincipal(join(home, "Projects")), null);
    });

    it("bots do Orca e o vault são ignorados", () => {
        const vault = join(home, "second-brain");
        assert.equal(pastaIgnorada(join(home, ".orca", "bots", "briefing"), vault), true);
        assert.equal(pastaIgnorada(join(vault, "projetos"), vault), true);
        assert.equal(pastaIgnorada(join(home, "Projects", "x"), vault), false);
        assert.equal(pastaIgnorada(join(home, ".orcax"), vault), false, "prefixo parecido não conta");
    });

    it("slug vem do nome da pasta, sem acento nem espaço", () => {
        assert.equal(slugDoRepo("/x/HackBrasil - HumanoBIll"), "hackbrasil-humanobill");
        assert.equal(slugDoRepo("/x/Promoção da Saúde"), "promocao-da-saude");
        assert.equal(slugDoRepo("/x/HeitorM50.github.io"), "heitorm50-github-io");
    });
});
