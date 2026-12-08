// The SDK's wallet read pass must verify on Inaya's server (inaya-network-dapp/src/lib/walletReadAuth.js).
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { ethers } from "ethers";
import { Metadata } from "../src/metadata.js";

function verify(header, claimed) {
  const { address, issuedAt, signature } = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
  assert.equal(address, claimed.toLowerCase());
  assert.equal(ethers.verifyMessage(Metadata.buildWalletPassMessage(address, issuedAt), signature).toLowerCase(), address);
}

test("listFiles sends a verifiable pass and signs only once", async () => {
  const wallet = ethers.Wallet.createRandom();
  const sign = mock.method(wallet, "signMessage");
  const seen = [];
  mock.method(globalThis, "fetch", async (url, opts) => { seen.push(opts?.headers?.["x-inaya-wallet-auth"]); return new Response(JSON.stringify({ files: [], folders: [], shares: [] }), { status: 200 }); });
  await Metadata.listFiles({ owner: wallet.address, connection: wallet });
  await Metadata.listFolders({ owner: wallet.address, connection: wallet });
  await Metadata.listSharedWithMe({ owner: wallet.address, connection: wallet });
  assert.equal(sign.mock.callCount(), 1);
  for (const h of seen) verify(h, wallet.address);
  mock.restoreAll();
});

test("listFiles without a connection or pass explains what's needed", async () => {
  await assert.rejects(Metadata.listFiles({ owner: ethers.Wallet.createRandom().address }), /connection|walletPass/);
});
