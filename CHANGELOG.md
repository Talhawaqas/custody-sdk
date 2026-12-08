# Changelog

All notable changes to `@inaya-network/custody-sdk` are documented here. Format loosely
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

This file starts with the SOW that introduced release-verification infrastructure
(reproducible builds, published checksums, content-addressed delivery — see
`docs/VERIFYING_RELEASES.md`). Earlier history lives in `git log` — publishing before this
point was manual, undocumented per-release, so it isn't reconstructed here beyond a
summary. Going forward, `.github/workflows/release.yml` fails a tag push that doesn't
also update this file, so every released version has a real entry.

## [Unreleased]

## [1.0.18-beta] - 2026-12-09

Same code as 1.0.17-beta, which npm refused because the trusted-publisher link was not set up yet.

## [1.0.17-beta] - 2026-12-09

Same code as 1.0.16-beta, which was tagged on the wrong commit and never reached npm. Release
workflows now run on Node 24 so npm trusted publishing works. Ships with node-daemon 0.1.3
(same code as the unpublished 0.1.2: signed node registration).

## [1.0.16-beta] - 2026-12-09

Same contents as 1.0.15-beta. Release now publishes through npm trusted publishing (OIDC); 1.0.14-beta and 1.0.15-beta were tagged but never reached npm.

## [1.0.15-beta] - 2026-12-09

Same contents as 1.0.14-beta, which was tagged but never published to npm.

## [1.0.14-beta] - 2026-12-08

Security Review 8 Dec 2026 follow-up (wallet read pass, optional 600k PBKDF2 reads).

### Added

- `Metadata.getWalletPass({ connection })`: signs Inaya's daily wallet read pass (one plain message, no funds moved) and returns the `x-inaya-wallet-auth` header value.

- `reconstructAndDecrypt` takes an optional `iterations` list, e.g. `[100000, PBKDF2_STRONG_ITERATIONS]`, to open files whose key used 600,000 PBKDF2 rounds (write them with `deriveVaultKey({ passkey, salt, iterations: PBKDF2_STRONG_ITERATIONS })`). The default stays 100,000 only, so React Native apps don't pay for extra derivations on a wrong passkey.

### Changed (breaking against inayanetwork.com since the 8 Dec 2026 security fix)

- `Metadata.listFiles`, `listFolders` and `listSharedWithMe` now need the owner's `connection` (signs once a day, cached in memory) or a `walletPass`. Inaya's list routes refuse a bare `owner` address. `Analytics.getWalletStorageStats` passes its `connection` through.

- `InayaKernel.IdentityIntegration`: a thin, stateless client for the Identity Integration API (`/api/integrations/identity/*`) and its signed inbound webhooks (HMAC-SHA256 over timestamp and raw body, header `X-Inaya-Signature: v1=...`), for automation platforms, RMM scripts and small services. It only talks to Inaya; nothing in it talks to Entra, Active Directory or Rewst. Per-call `{ baseUrl, credential }`, no hidden configuration and no singleton, like `TrustPlatform`. Verified against a local stand-in server (3 tests); it is not yet exercised by a real Rewst workflow.

## [1.0.10-beta]

Fixes a real correctness bug in the release-verification infrastructure itself, found by
actually doing the "independent party reproduces and verifies a release" step from the
SOW's Definition of Done against v1.0.9-beta rather than just asserting it works: this
repo's own git-tree-hash and a fresh Windows checkout's git-tree-hash for the identical
tagged commit came out *different*. Root cause: `CHECKSUMS.md`'s git-tree hash was
computed via `git archive HEAD | sha256sum`, hashing a tar serialization of the tree --
not guaranteed byte-identical across git versions (confirmed: local git 2.55.0 vs
ubuntu-latest's git produced different bytes for the same content). That's the opposite
of what publishing a reproducible hash is for.

### Fixed
- `.github/workflows/release.yml` now computes the git tree hash via
  `git rev-parse HEAD^{tree}` -- git's own content-addressed tree object id, which is
  identical on every git install by construction, instead of re-serializing the tree
  through `git archive`.
- `docs/VERIFYING_RELEASES.md` and `CHECKSUMS.md` updated to match, and to document a
  related, narrower caveat: byte-for-byte `npm pack` tarball reproducibility isn't
  guaranteed across npm versions either, so the verification steps now recommend
  downloading the tarball CI actually attached to the GitHub Release (always matches, by
  definition) plus a file-content diff against the tagged source, rather than re-running
  `npm pack` locally and comparing hashes.
- `package.json` was also missing a `repository` field, which `npm publish --provenance`
  requires to match against the GitHub Actions build attestation -- added.

## [1.0.9-beta]

The first release actually cut through `.github/workflows/release.yml` itself, rather than
published by hand — verifies the pipeline end to end (test suite, dual checksums, npm
provenance, IPFS pin, `CHECKSUMS.md`/GitHub Release) for real. No source changes beyond
this entry and the version bump; 1.0.8-beta's changes (below) are what's actually being
verified by this release.

Getting this pipeline green surfaced two real infrastructure bugs, both fixed in this
version rather than reverting to a manual publish: the compute-heavy PBKDF2 test suite
needed a longer `--test-timeout` on CI hardware than it does locally, IPFS pinning was
built as a hard blocker for the whole release (a third-party Pinata plan-limit failure
shouldn't be able to stop `npm publish`), and `package.json` was missing a `repository`
field, which `npm publish --provenance` requires to match against the GitHub Actions
build attestation.

## [1.0.8-beta]

### Added
- `reconstructAndDecrypt` is now exposed on `InayaKernel` and as a named export (was
  previously implemented internally and used by `retrieveAndReconstruct()`, but not
  reachable directly — needed so consumers with their own shard-fetch logic, like
  inaya-network-dapp's dual-gateway fallback, can decrypt without going through the
  full on-chain-lookup-plus-fetch flow).
- `test/webCryptoCompat.test.mjs` — a committed, automated proof that this package's
  `@noble/`-based crypto and the browser `crypto.subtle`-based implementation it was
  ported from (and that inaya-network-dapp used to run independently) are byte-identical
  and cross-decryptable, not just claimed-compatible in a comment.
- `package.json`'s `files` allowlist (`src`, `README.md`, `LICENSE`) — the published npm
  tarball previously shipped the entire monorepo (~125 files, every `packages/*`
  workspace, tests, examples); now it ships only what `@inaya-network/custody-sdk` is.
- `CHECKSUMS.md`, `docs/VERIFYING_RELEASES.md`, `.github/workflows/release.yml` — release
  verification infrastructure (see that workflow/doc for what publishing a release now
  does and how a third party independently verifies one).

### Changed
- `inaya-network-dapp`'s own client-side encryption (previously two independent,
  duplicated `crypto.subtle` implementations — `src/lib/clientCrypto.js` and
  `src/app/page.js`'s inline copy, neither importing this SDK) now runs through this
  package's `deriveVaultKey`/`disperseAndSlice`/`reconstructAndDecrypt` directly. This
  package's crypto was originally *ported from* that dApp code; now the dApp imports it
  back, so verifying this package's source actually verifies what protects a web upload,
  not just what protects a mobile one.

## [1.0.7-beta]
Version bump; see `git log` around `1780ee6` for the underlying changes.

## [1.0.6-beta]
Added User-Controlled Master Node Passkey Backup & Recovery (`passkeyBackup.js`,
`createPasskeyBackup`/`restorePasskeyBackup`/`isPasskeyBackupEnvelope`).

## [1.0.4-beta] – [1.0.5-beta]
First public npm publish. The very first publish accidentally shipped `.claude/` dev
tooling and stress-test data dumps (no `.npmignore` existed yet) — fixed by hand-writing
`.npmignore` (superseded by the `files` allowlist above). Replaced `crypto.subtle` with
`@noble/hashes`/`@noble/ciphers` for React Native compatibility. Added the open-source
ecosystem packages: `@inaya-network/react`, `inaya-cli`, `create-inaya-dapp`.
