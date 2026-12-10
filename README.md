# `@sottle/oar-wake`

[![npm version](https://img.shields.io/npm/v/@sottle/oar-wake)](https://www.npmjs.com/package/@sottle/oar-wake)
[![CI](https://img.shields.io/github/actions/workflow/status/sottle/oar-wake/ci.yml?branch=main&label=CI)](https://github.com/sottle/oar-wake/actions/workflows/ci.yml)
[![node](https://img.shields.io/node/v/@sottle/oar-wake)](https://github.com/sottle/oar-wake/blob/main/package.json)
[![license](https://img.shields.io/npm/l/@sottle/oar-wake)](https://github.com/sottle/oar-wake/blob/main/LICENSE)

Read-only session history & normalized transcript companion for `@botiverse/oar`.

> `oar` drives an agent's voyage; `oar-wake` reads the trail left behind.

## Design Principles

- **Strictly read-only**: never mutates or locks local agent session stores.
- **One adapter per runtime**: each of the 14 `@botiverse/oar` runtimes lives in its own module under `src/adapters/<runtime>.ts`, registered in `defaultWakes`.
- **Explicit capability contracts**: mirrors OAR's `InventoryResult` style (`ok` | `not_found` | `unsupported`) — runtimes without readable local history honestly report `{ kind: "unsupported", code: "native_history_unavailable", reason }` instead of guessing.
- **Built-in hygiene**: redacts common secrets (`sk-`, `ghp_`, `ghu_`, `Bearer`, private keys) and filters automated/headless JSON batch prompts by default.

## Supported Runtimes

| Runtime | Display Name | Strategy | Local Store Paths | Resume Command |
| :--- | :--- | :--- | :--- | :--- |
| `antigravity` | Antigravity | `filesystem` | `$GEMINI_HOME` / `~/.gemini/antigravity-cli/brain` | `agy --resume <id>` |
| `claude` | Claude Code | `filesystem` | `$CLAUDE_CONFIG_DIR` / `~/.claude/projects` | `claude --resume <id>` |
| `codebuddy` | CodeBuddy Code | `filesystem` | `$CODEBUDDY_CONFIG_DIR` / `~/.codebuddy/{projects,sessions}` | — |
| `codex` | Codex | `filesystem` | `$CODEX_HOME` / `~/.codex/sessions` | `codex resume <id>` |
| `cursor` | Cursor Agent | `unsupported`* | `~/.cursor/agent-transcripts` *(read if present)* | — |
| `devin` | Devin | `unsupported` | Remote-only | — |
| `dsh` | DeepSeek Harness | `filesystem` | `$DSH_HOME` / `~/.dsh/sessions` | — |
| `factory` | Factory Droid | `filesystem` | `~/.factory/sessions` | `droid --resume <id>` |
| `grok` | Grok Build | `unsupported`* | `$GROK_HOME` / `~/.grok/sessions` *(read if present)* | — |
| `kimi` | Kimi Code | `filesystem` | `$KIMI_CODE_HOME` / `~/.kimi/sessions` | `kimi --session <id>` |
| `opencode` | OpenCode | `filesystem` | `$XDG_DATA_HOME` / `~/.local/share/opencode/storage` | `opencode --session <id>` |
| `pi` | Pi | `filesystem` | `$PI_CODING_AGENT_DIR` / `~/.pi/agent/sessions` | `pi --session "<path>"` |
| `qoder` | Qoder | `filesystem` | `$QODER_HOME` / `~/.qoder/{projects,sessions}` | — |
| `qwen` | Qwen Code | `filesystem` | `~/.qwen/{projects,sessions,tmp}` | `qwen --resume <id>` |

*\* `cursor` and `grok` default to `unsupported` because they do not guarantee a stable local plaintext store, but will read local transcript files if the directory is present on disk.*

## Install

```bash
npm install @sottle/oar-wake
# or
bun add @sottle/oar-wake
```

## Usage

```ts
import { defaultWakes, listWakes, readWake } from "@sottle/oar-wake";

// Inspect runtime capabilities and local store availability
const runtimes = defaultWakes.describe();

// List recent sessions from one or more runtimes (or omit for all readable runtimes)
const listed = await listWakes("claude", {
  minTurns: 3,
  limit: 20,
  excludeAutomated: true,
});

if (listed.kind === "ok") {
  for (const session of listed.value) {
    const transcript = await readWake(session.runtimeId, session.id, {
      redactSecrets: true,
      includeToolNames: true,
    });
    if (transcript.kind === "ok") {
      console.log(transcript.value.title, transcript.value.messages.length);
    }
  }
}
```

## Development

```bash
bun test
```

## License

Apache-2.0 — see [LICENSE](./LICENSE).
