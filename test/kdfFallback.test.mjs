import { test } from "node:test";
import assert from "node:assert/strict";
import { deriveVaultKey, disperseAndSlice, reconstructAndDecrypt, generateSecureSalt, PBKDF2_STRONG_ITERATIONS } from "../src/crypto.js";

const file = () => new Blob(["hello inaya"], { type: "text/plain" });
for (const iterations of [undefined, PBKDF2_STRONG_ITERATIONS]) {
  test(`reconstructAndDecrypt opens a file written with ${iterations ?? "default"} rounds; a wrong passkey fails`, async () => {
    const encryptionKey = await deriveVaultKey({ passkey: "pk", salt: generateSecureSalt(16), ...(iterations ? { iterations } : {}) });
    const { shardAlpha, shardBeta } = await disperseAndSlice({ file: Object.assign(file(), { name: "a.txt" }), encryptionKey });
    const both = [100000, PBKDF2_STRONG_ITERATIONS];
    const url = await reconstructAndDecrypt({ shardAlpha, shardBeta, passkey: "pk", ...(iterations ? { iterations: both } : {}) });
    assert.match(url, /^data:text\/plain/);
    await assert.rejects(reconstructAndDecrypt({ shardAlpha, shardBeta, passkey: "nope", iterations: both }));
  });
}
