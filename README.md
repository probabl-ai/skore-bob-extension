# Skore Agent

Get the Skore Agent capabilities combined with the power of Bob.

## What it does

On startup, the extension registers two things in IBM Bob:

- the **skore** MCP server, at the URL you give it (for example `https://<hub api>/mcp/bob`)
- the **Skore Agent** custom mode, which always uses the skore MCP server and its skills

After an install that changed something, it opens a new Bob chat with **Skore Agent** selected.

The Skore Agent mode stops and says so when no skore MCP tool is available (server
disconnected, failed or unauthenticated) instead of doing the task another way.

Other MCP servers and modes are left untouched. On the skore server it sets only `type` and
`url`, so your other settings on it (timeout, disabled, ...) stay. Startup only adds a missing
server; only the install command changes its URL. An existing Skore Agent mode you edited is
never overwritten; one left as version 0.1.0 wrote it is upgraded. Running it again changes nothing.

## Usage

1. Download the `.vsix` from the [latest release](https://github.com/probabl-ai/skore-bob-extension/releases/latest)
   and install it in Bob (**Extensions: Install from VSIX…**).
2. Enter the Skore MCP server URL when asked. The extension checks that an MCP server answers
   there before saving it in `skoreBobSetup.mcpUrl`.
3. A new chat opens in **Skore Agent** mode. Run **Skore: New Bob chat with Skore Agent** to open another one.
4. Reload the window if the server or agent does not appear.

To change the URL or run the install by hand, use **Skore: Install MCP server and agent in Bob**.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `skoreBobSetup.mcpUrl` | empty | URL of the Skore MCP server. Asked on first install when empty. |
| `skoreBobSetup.autoInstall` | `true` | Install automatically on startup. |
| `skoreBobSetup.scope` | `global` | `global` writes to `~/.bob/settings`, `workspace` writes to `<workspace>/.bob`. |

## Build

```sh
npm ci
npm test
npm run package
```

This writes `skore-bob-setup-<version>.vsix`. The tests stub Bob's API and never touch your
real `~/.bob`. To test a built package, unzip it and run `node test/extension.test.js <dir>/extension`.

## Release

Bump `version` in `package.json`, commit, then push a matching tag:

```sh
git tag v1.0.1
git push origin main v1.0.1
```

The `release` workflow tests and packages the extension, then publishes the GitHub release
with the `.vsix`. It fails if the tag does not match `package.json`.
