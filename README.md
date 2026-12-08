# oar-wake

Read-only session history & normalized transcript companion for `@botiverse/oar`.

> `oar` drives an agent's voyage; `oar-wake` reads the trail left behind.

## Design Principles

- **Zero side effects**: strictly read-only over local runtime session stores.
- **Explicit capability contracts**: mirrors OAR's `InventoryResult` style — runtimes without readable local history honestly return `{ kind: "unsupported", ... }` instead of guessing.
- **Built-in hygiene**: redacts common secrets (`sk-`, `ghp_`, `ghu_`, `Bearer`, private keys) and filters automated/headless JSON batch turns by default.
- **All 14 OAR runtimes registered** in `defaultWakes`:
  - **Tier 1 (Dedicated schema parsers)**: `claude`, `codex`, `pi`, `antigravity`, `kimi`, `opencode`
  - **Tier 2 (Local store adapters)**: `qwen`, `factory`, `codebuddy`, `qoder`, `dsh`
  - **Tier 3 (Local-if-present / honest unsupported)**: `cursor`, `grok`, `devin`

## Usage

```ts
import { defaultWakes, listWakes, readWake } from "oar-wake";

const listed = await listWakes("claude", { minTurns: 3, limit: 20 });
if (listed.kind === "ok") {
  for (const session of listed.value) {
    const transcript = await readWake(session.runtimeId, session.id);
    // ...
  }
}
```
