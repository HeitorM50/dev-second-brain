import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { dataLocal } from "../src/datas.js";

describe("dataLocal", () => {
    const tz = process.env["TZ"];
    afterEach(() => {
        if (tz === undefined) delete process.env["TZ"];
        else process.env["TZ"] = tz;
    });

    it("21h30 em Brasília ainda é hoje, embora em UTC já seja amanhã", () => {
        process.env["TZ"] = "America/Sao_Paulo";
        const instante = new Date("2026-12-27T00:30:00Z");
        assert.equal(instante.toISOString().slice(0, 10), "2026-12-27");
        assert.equal(dataLocal(instante), "2026-12-26");
    });
});
