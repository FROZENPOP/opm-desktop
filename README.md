# OPM Desktop

A desktop app for the [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) coding agent: pick a folder, type a prompt, and watch the answer from `pi --mode rpc` stream in. Electron + React + TypeScript. The design contract is [ARCHITECTURE.md](ARCHITECTURE.md).

## Prerequisites

- Windows, Node 22
- Pi 1.8+ installed and configured, with `pi` on PATH (`pi --version`)

## Scripts

| Script | What it does |
|---|---|
| `npm run dev` | Start the app with hot reload |
| `npm run build` | Build main, preload and renderer into `out/` |
| `npm run typecheck` | `tsc` over every tsconfig |
| `npm run lint` | ESLint, no warnings allowed |
| `npm test` | Unit tests (vitest) |
| `npm run test:e2e` | Build, then the Playwright smoke test against the fake Pi |

## Using a different Pi

Set `OPM_PI_BIN` to the command to run instead of `pi`. It is split on spaces, so a script works:

```powershell
$env:OPM_PI_BIN = "node test/fake-pi/fake-pi.mjs"; npm run dev
```

`test/fake-pi/fake-pi.mjs` speaks the RPC protocol with canned output (no model needed). Its scenarios are in `SCENARIOS` at the top of the file; start a prompt with `slow:` for a long stream.
