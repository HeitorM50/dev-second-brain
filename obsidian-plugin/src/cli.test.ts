import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { rodar, rodarJson } from "./cli";

describe("cli", () => {
    it("devolve código, stdout e stderr sem rejeitar em código != 0", async () => {
        const r = await rodar(process.execPath, ["-e", "process.stdout.write('oi'); process.stderr.write('e'); process.exit(3)"]);
        assert.deepEqual(r, { codigo: 3, stdout: "oi", stderr: "e" });
    });

    it("argumento com aspas e $() chega literal (sem shell)", async () => {
        const r = await rodar(process.execPath, ["-e", "process.stdout.write(process.argv[1])", "a\"b $(echo x)"]);
        assert.equal(r.stdout, "a\"b $(echo x)");
    });

    it("rejeita quando o binário não existe", async () => {
        await assert.rejects(rodar("/nao/existe/bin", []), /Não consegui executar/);
    });

    it("rodarJson interpreta o stdout e envia a entrada padrão", async () => {
        const v = await rodarJson<{ n: number }>(process.execPath, ["-e", "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify({n:s.length})))"], { entrada: "abc" });
        assert.deepEqual(v, { n: 3 });
    });
});
