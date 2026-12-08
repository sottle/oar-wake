import { antigravityWakeAdapter } from "./adapters/antigravity.js";
import { claudeWakeAdapter } from "./adapters/claude.js";
import { codebuddyWakeAdapter } from "./adapters/codebuddy.js";
import { codexWakeAdapter } from "./adapters/codex.js";
import { cursorWakeAdapter } from "./adapters/cursor.js";
import { devinWakeAdapter } from "./adapters/devin.js";
import { dshWakeAdapter } from "./adapters/dsh.js";
import { factoryWakeAdapter } from "./adapters/factory.js";
import { grokWakeAdapter } from "./adapters/grok.js";
import { kimiWakeAdapter } from "./adapters/kimi.js";
import { opencodeWakeAdapter } from "./adapters/opencode.js";
import { piWakeAdapter } from "./adapters/pi.js";
import { qoderWakeAdapter } from "./adapters/qoder.js";
import { qwenWakeAdapter } from "./adapters/qwen.js";
import type {
  ListWakesOptions,
  ReadWakeOptions,
  WakeAdapter,
  WakeResult,
  WakeRuntimeDescriptor,
  WakeSummary,
  WakeTranscript,
} from "./types.js";

export class WakeRegistry {
  private readonly adapters: Map<string, WakeAdapter>;

  constructor(adapters: readonly WakeAdapter[]) {
    this.adapters = new Map();
    for (const adapter of adapters) {
      this.adapters.set(adapter.id, adapter);
    }
  }

  list(): WakeAdapter[] {
    return Array.from(this.adapters.values());
  }

  get(runtimeId: string): WakeAdapter | undefined {
    return this.adapters.get(runtimeId);
  }

  require(runtimeId: string): WakeAdapter {
    const adapter = this.adapters.get(runtimeId);
    if (!adapter) {
      throw new Error(`No oar-wake adapter registered for runtime '${runtimeId}'.`);
    }
    return adapter;
  }

  describe(options?: Pick<ListWakesOptions, "env" | "homeDir">): WakeRuntimeDescriptor[] {
    return this.list().map((adapter) => ({
      id: adapter.id,
      displayName: adapter.displayName,
      capabilities: adapter.capabilities,
      hasLocalStore: adapter.hasLocalStore(options),
    }));
  }
}

export function createWakeRegistry(adapters: readonly WakeAdapter[]): WakeRegistry {
  return new WakeRegistry(adapters);
}

/**
 * Default registry covering all 14 @botiverse/oar runtimes (13 defaultRuntimes + cursor).
 */
export const defaultWakes: WakeRegistry = createWakeRegistry([
  antigravityWakeAdapter,
  claudeWakeAdapter,
  codebuddyWakeAdapter,
  codexWakeAdapter,
  cursorWakeAdapter,
  devinWakeAdapter,
  dshWakeAdapter,
  factoryWakeAdapter,
  grokWakeAdapter,
  kimiWakeAdapter,
  opencodeWakeAdapter,
  piWakeAdapter,
  qoderWakeAdapter,
  qwenWakeAdapter,
]);

export async function listWakes(
  runtimeIds?: string | readonly string[],
  options?: ListWakesOptions,
  registry: WakeRegistry = defaultWakes
): Promise<WakeResult<WakeSummary[]>> {
  if (typeof runtimeIds === "string") {
    const adapter = registry.get(runtimeIds);
    if (!adapter) {
      return {
        kind: "unsupported",
        code: "not_installed",
        reason: `No oar-wake adapter registered for runtime '${runtimeIds}'.`,
      };
    }
    return adapter.list(options);
  }

  const targets =
    runtimeIds && runtimeIds.length > 0
      ? runtimeIds.map((id) => registry.get(id)).filter((a): a is WakeAdapter => Boolean(a))
      : registry.list().filter((a) => a.capabilities.list);

  const combined: WakeSummary[] = [];
  let partial = false;
  const perRuntimeLimit = options?.limit ?? 50;

  await Promise.all(
    targets.map(async (adapter) => {
      try {
        const res = await adapter.list({ ...options, limit: perRuntimeLimit });
        if (res.kind === "ok") {
          combined.push(...res.value);
          if (res.partial) partial = true;
        }
      } catch {
        partial = true;
      }
    })
  );

  combined.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return {
    kind: "ok",
    value: combined.slice(0, options?.limit ?? 100),
    partial,
  };
}

export async function readWake(
  runtimeId: string,
  sessionId: string,
  options?: ReadWakeOptions,
  registry: WakeRegistry = defaultWakes
): Promise<WakeResult<WakeTranscript>> {
  const adapter = registry.get(runtimeId);
  if (!adapter) {
    return {
      kind: "unsupported",
      code: "not_installed",
      reason: `No oar-wake adapter registered for runtime '${runtimeId}'.`,
    };
  }
  return adapter.read(sessionId, options);
}
