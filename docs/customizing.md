# Make it yours

OPM Desktop is meant to be shaped around how you work. There are two layers: teaching **Pi** (no code, and it carries over to Pi in a terminal too), and changing **the app** itself (a fork, or a pull request if it would help others). Share what you build: a prompt template, a skill or an extension that others could use is welcome as an [issue labelled `showcase`](https://github.com/FROZENPOP/opm-desktop/issues?q=label%3Ashowcase).

`<agent-dir>` below is `%USERPROFILE%\.pi\agent` on Windows and `~/.pi/agent` on a Mac, unless you set `PI_CODING_AGENT_DIR`. Finder hides folders whose name starts with a dot: press Cmd+Shift+G and type the path.

## Without writing code

### Instructions

**Settings → Instructions** (or `/instructions`) is a text box Pi follows in every folder: your coding style, the tools you prefer, how terse to be. It is saved as `<agent-dir>/AGENTS.md`, so Pi in a terminal reads the same text; **Load from file…** fills it from an existing file. New sessions pick it up; `/reload` applies it to the current one.

For one project only, put an `AGENTS.md` in that folder (Pi reads it from the folder and its parents).

### Prompt templates: your own slash commands

A Markdown file in `<agent-dir>/prompts/` becomes a command. `prompts/review.md`:

```markdown
---
description: Review the uncommitted changes
---
Review the uncommitted changes in this repository. List real bugs first, each with the file and line, then anything risky. Skip style nits.
```

Type `/` in the app and `/review` is in the list with its description. Run `/reload` (or start a new session) after adding one. Templates can take arguments; see Pi's [prompt templates](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/prompt-templates.md).

### Skills

A skill is a folder with a `SKILL.md` that teaches Pi a procedure it loads only when relevant (how your team deploys, how to write a migration). Put it in `<agent-dir>/skills/<name>/` or a project's `.agents/skills/`. Skills show in the slash list as `/skill:<name>`. See Pi's [skills](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/skills.md).

### Models

`<agent-dir>/models.json` lists the endpoints and models Pi can use: local servers (Ollama, llama.cpp, LM Studio, vLLM) or any OpenAI-compatible API, with context sizes, image input and per-model settings. Everything there appears in the app's model menu; star the ones you use most. See Pi's [models](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/models.md).

### Pi extensions

Extensions are TypeScript files Pi loads at start: new tools for the model, new slash commands, hooks on every tool call (block a command, log, rewrite output). Put one in `<agent-dir>/extensions/` and it loads in every session the app starts; its commands appear in the slash list and the Environment section. A minimal one, `<agent-dir>/extensions/hello.ts`:

```ts
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'

export default function (pi: ExtensionAPI): void {
  pi.registerCommand('hello', {
    description: 'Say hello',
    handler: async (_args, ctx) => ctx.ui.notify('Hello from my extension', 'info')
  })
}
```

Pi's [extensions guide](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md) covers tools, events and UI (approval cards and notices show in the app). The app's own extensions in [`resources/pi-extensions`](../resources/pi-extensions) are working examples. Extensions run with your permissions: only install ones you have read.

### In the app

Theme (`/theme light|dark|system`), favourite models, the default permission level, which right-pane sections are open, and collapsed folders are all remembered between runs.

## Changing the app

The code is small on purpose. [CONTRIBUTING.md](../CONTRIBUTING.md) has the setup; [ARCHITECTURE.md](../ARCHITECTURE.md) explains how the pieces fit. Some starting points:

| To change | Look at |
|---|---|
| Colours, fonts, spacing, radius, widths | [`src/renderer/src/styles/tokens.css`](../src/renderer/src/styles/tokens.css): one variable each, light at the top and dark in the media query. Every component reads these, so a new palette is one file. |
| Add an app slash command | Add it to `APP_COMMANDS` in [`features/chat/builtins.ts`](../src/renderer/src/features/chat/builtins.ts) and handle it in the `switch` in [`features/chat/composer.tsx`](../src/renderer/src/features/chat/composer.tsx); `/help` lists it automatically. |
| Add a keyboard shortcut | The `SHORTCUTS` list in [`features/chat/hotkeys.ts`](../src/renderer/src/features/chat/hotkeys.ts) drives both `/help` and the handler in [`app/shortcuts.ts`](../src/renderer/src/app/shortcuts.ts). Write the keys the Windows way (`Ctrl+N`); [`platform.ts`](../src/renderer/src/platform.ts) turns them into Cmd and Option on a Mac. |
| Bundle an extension with the app | Put it in [`resources/pi-extensions`](../resources/pi-extensions), add it to `EXTENSIONS` in [`src/main/pi/pi-process.ts`](../src/main/pi/pi-process.ts) and to the list in the Environment section ([`features/panels/environment-panel.tsx`](../src/renderer/src/features/panels/environment-panel.tsx)). |
| A new right-pane section | [`features/panels`](../src/renderer/src/features/panels): each section is one component in the pane's list. |
| How messages, tools and diffs render | [`features/chat`](../src/renderer/src/features/chat) (transcript, tool rows, markdown) and [`features/diff`](../src/renderer/src/features/diff). |
| The app's name and icon | `productName` and `appId` in [`electron-builder.yml`](../electron-builder.yml), and [`build/make-icon.mjs`](../build/make-icon.mjs), which draws the Windows icon, the Mac icon and the menu bar image. |
| Use a different agent binary | Set `OPM_PI_BIN` to the command to run instead of `pi` (it gets `--mode rpc` appended). |

Each feature lives in its own folder under `src/renderer/src/features`, talks to the rest through the store (`src/renderer/src/store`) and to Pi through the main process (`src/main`), so you can usually change one without touching the others. If you build something others would want, a pull request is very welcome.
