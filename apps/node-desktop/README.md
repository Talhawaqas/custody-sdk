# Inaya Node (desktop app)

A desktop app for Inaya node operators, for Windows, macOS and Linux. It does what `@inaya-network/node-daemon` does, without the command line:

- create a node wallet, or use an existing one (the key is stored encrypted with your password, never in plain text)
- register the node on-chain and with Inaya
- keep the node checking in every 5 minutes, also with the window closed (it stays in the tray / menu bar)
- show registration, uptime score, last check-in, rewards and wallet balance
- optionally remember the password in the system keychain and open when the computer starts

It shares its wallet file (`~/.inaya/node-daemon/config.json`) with the command-line daemon, so an operator who already ran
`inaya-node-daemon login` just unlocks with the same password. Run either the app or the daemon's background service, not both.

## Develop

```sh
npm install
npm test     # node logic, no network
npm start    # opens the app
```

## Release

Raise `version` in this folder's `package.json` and push to `main-8783hm`. The "Release node desktop app" workflow builds the
Windows, Mac and Linux installers and publishes them as the GitHub Release `node-desktop-v<version>`.
The app is not code-signed yet, so the first launch shows a one-time warning (see the release notes).
