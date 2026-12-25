# Contributing

Thanks for wanting to make OPM Desktop better. Bug reports, ideas, docs fixes, prompt templates and extensions to share, and code are all welcome.

## Before you start

- **Bugs:** open an [issue](https://github.com/FROZENPOP/opm-desktop/issues) with what you did, what you expected and what happened, plus the Pi version, model and app version (the Environment section and Settings show them). Screenshots help.
- **Features and bigger changes:** open an issue first and describe the idea, so we can agree on the shape before you spend time on code. Small fixes can go straight to a pull request.
- **Security problems:** please don't open a public issue; see [SECURITY.md](SECURITY.md).

## Set up

Windows or an Apple Silicon Mac, Node 22.19+, and [Pi](https://github.com/earendil-works/pi) 1.8+ on PATH (see the [setup guide](docs/setup.md)).

```sh
git clone https://github.com/FROZENPOP/opm-desktop.git
cd opm-desktop
npm ci
npm run dev
```

| Script | What it does |
|---|---|
| `npm run dev` | The app with hot reload |
| `npm run typecheck` | TypeScript over every project |
| `npm run lint` | ESLint, no warnings allowed |
| `npm test` | Unit tests (vitest) |
| `npm run test:e2e` | Builds, then the Playwright end-to-end tests against the fake Pi |
| `npm run dist` | The installer for the system you are on: `dist/OPM-Desktop-Setup.exe` or `dist/OPM-Desktop-mac-arm64.dmg`. `dist:win` and `dist:mac` name one; each works only on its own system |
| `npm run test:packaged` | Tests against the built installer's app |

**No model needed for development.** `test/fake-pi/fake-pi.mjs` speaks Pi's RPC protocol with canned answers. The tests use it automatically. To point the app at it, in PowerShell: `$env:OPM_PI_BIN = "node test/fake-pi/fake-pi.mjs"; npm run dev`; on a Mac: `OPM_PI_BIN="node test/fake-pi/fake-pi.mjs" npm run dev`.

**Headless runs.** `OPM_HEADLESS=1` keeps the window hidden. The e2e tests always set it; set it for any scripted or agent-driven run too, and never script the real mouse or keyboard.

## How the code is organised

[ARCHITECTURE.md](ARCHITECTURE.md) is the design contract: the layers (main process, preload bridge, renderer), the IPC channels, the bundled Pi extensions, and the UI rules. Read the part your change touches. Each renderer feature has its own folder under `src/renderer/src/features`; [docs/customizing.md](docs/customizing.md#changing-the-app) points at the usual starting places.

## Rules for changes

- **TypeScript strict.** No `any` (use `unknown` and narrow), no `@ts-ignore`, no `eslint-disable`.
- **Tests with every change.** Unit tests sit beside the code as `*.test.ts(x)`; user-visible behaviour also gets an e2e test in `test/e2e`. A bug fix comes with a test that fails without the fix.
- **Both systems.** The app runs on Windows and macOS, and a change for one must not change the other. CI runs the unit tests and the remote-control and Archive e2e tests on Windows; a maintainer runs the whole macOS gate on a Mac before merging, and the iPhone app's tests in Xcode. A test of something only one system has is skipped on the other, never removed.
- **Security stays on.** `contextIsolation`, `sandbox` and no `nodeIntegration` in the renderer; the preload exposes only narrow functions; Markdown never renders raw HTML; links open in the system browser only after an `http(s)` check. The app itself makes no network calls (Pi does, through its extensions).
- **Errors are visible.** Never swallow an error: show it where the person will see it, in words they can act on.
- **No new dependencies** without discussing it in the issue first; the standard library and what's already installed usually cover it.
- **Accessibility.** Everything works from the keyboard, controls have labels, and both themes stay readable.
- **Your own work.** Don't add other products' names, logos, icons or artwork to the app; inspiration is fine, copying isn't.
- **Keep it small.** One change per pull request, the smallest diff that does it well, and no unrelated reformatting.

## Sending a pull request

1. Fork, and branch from `main`.
2. Make the change with its tests and, if it changes behaviour, update the docs (`README.md`, `docs/`, or `ARCHITECTURE.md`).
3. Run the checks; all must pass:
   ```sh
   npm run typecheck; npm run lint; npm test; npm run test:e2e
   ```
   If you changed `src/main`, `src/preload`, `resources/` or packaging, also run `npm run dist; npm run test:packaged`.
4. Open the pull request: say what changed and why, how you tested it, and add a screenshot (light and dark) for anything visible.

A maintainer reviews every pull request. Expect questions; they're about the change, not about you.

## Releases (maintainers)

1. Set the version in `package.json` and `package-lock.json` (`npm version 0.9.6 --no-git-tag-version` does both) and merge that to `main`.
2. Tag that commit `v` plus the version and push the tag. The [Release workflow](.github/workflows/release.yml) stops if the tag and `package.json` differ. Otherwise it runs every check, builds and tests both installers on GitHub's Windows and Mac machines, and attaches them to a **draft** release.
3. Write the release notes in the draft and publish it. Don't mark it as a pre-release: the README's download links point at the latest full release.

Starting the workflow by hand (**Actions → Release → Run workflow**) builds and tests both installers without making a release; download them from the run's page.

GitHub sometimes has no Mac free and cancels a job that has waited 15 minutes for one. Use **Re-run failed jobs** on the run's page.

## Sharing customizations

Prompt templates, skills and Pi extensions don't need to live in this repo to be useful. Share them in an issue labelled `showcase`, or publish them as a Pi package. Generally useful ones may be bundled with the app later.

## License

By contributing you agree that your contributions are licensed under the [MIT License](LICENSE).
