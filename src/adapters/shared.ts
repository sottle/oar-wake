import * as fs from "node:fs";
import * as path from "node:path";
import {
  countUserTurns,
  deriveTitle,
  finalizeMessages,
  isAutomatedSession,
  matchesCwdFilter,
  parseGenericRecords,
  parseSinceMs,
  readJsonlRecords,
  readJsonObject,
  toIsoString,
  walkSessionFiles,
} from "../normalize.js";
import type {
  KnownWakeRuntimeId,
  ListWakesOptions,
  ReadWakeOptions,
  WakeAdapter,
  WakeSummary,
  WakeTranscript,
} from "../types.js";

export function existingDirs(candidates: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of candidates) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    if (fs.existsSync(dir)) out.push(dir);
  }
  return out;
}

export function summarizeAndFilter(
  candidates: readonly WakeTranscript[],
  options?: ListWakesOptions
): WakeSummary[] {
  const minTurns = options?.minTurns ?? 1;
  const excludeAutomated = options?.excludeAutomated ?? true;
  const limit = options?.limit ?? 50;
  const sinceMs = parseSinceMs(options?.since);

  const filtered: WakeSummary[] = [];
  for (const t of candidates) {
    if (t.turnCount < minTurns) continue;
    if (!matchesCwdFilter(t.cwd, options?.cwd)) continue;
    if (sinceMs !== null && Date.parse(t.updatedAt) <= sinceMs) continue;
    const firstUser = t.messages.find((m) => m.role === "user")?.text ?? "";
    if (excludeAutomated && isAutomatedSession(firstUser, t.cwd, t.turnCount)) continue;
    filtered.push({
      id: t.id,
      runtimeId: t.runtimeId,
      runtimeName: t.runtimeName,
      title: t.title,
      ...(t.cwd ? { cwd: t.cwd } : {}),
      ...(t.model ? { model: t.model } : {}),
      startedAt: t.startedAt,
      updatedAt: t.updatedAt,
      turnCount: t.turnCount,
      ...(t.filePath ? { filePath: t.filePath } : {}),
      ...(t.resumeCommand ? { resumeCommand: t.resumeCommand } : {}),
    });
  }

  filtered.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return filtered.slice(0, limit);
}

export interface LocalStoreAdapterConfig {
  readonly id: KnownWakeRuntimeId;
  readonly displayName: string;
  readonly resolveDirs: (options?: Pick<ListWakesOptions, "env" | "homeDir">) => string[];
  readonly fileFilter?: (filePath: string, name: string) => boolean;
  readonly formatResumeCommand?: (sessionId: string, filePath: string) => string;
}

function parseGenericSessionFile(
  id: KnownWakeRuntimeId,
  displayName: string,
  filePath: string,
  mtimeMs: number,
  birthtimeMs: number,
  formatResumeCommand?: (sessionId: string, filePath: string) => string,
  readOpts?: ReadWakeOptions
): WakeTranscript | null {
  const records = filePath.endsWith(".jsonl")
    ? readJsonlRecords(filePath)
    : (() => {
        const obj = readJsonObject(filePath);
        return obj ? [obj] : [];
      })();
  if (records.length === 0) return null;

  const parsed = parseGenericRecords(records);
  const { messages, redactedCount } = finalizeMessages(parsed.messages, {
    includeToolNames: readOpts?.includeToolNames,
    redact: readOpts?.redactSecrets,
    maxMessages: readOpts?.maxMessages,
  });
  const turnCount = countUserTurns(messages);
  if (turnCount === 0) return null;

  const fallbackId = path.basename(filePath).replace(/\.(jsonl|json)$/i, "");
  const sessionId = parsed.sessionId ?? fallbackId;

  return {
    id: sessionId,
    runtimeId: id,
    runtimeName: displayName,
    title: parsed.title ?? deriveTitle(messages, `${displayName} ${sessionId.slice(0, 8)}`),
    ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
    ...(parsed.model ? { model: parsed.model } : {}),
    startedAt: toIsoString(parsed.startedAt, birthtimeMs),
    updatedAt: toIsoString(parsed.updatedAt, mtimeMs),
    turnCount,
    filePath,
    ...(formatResumeCommand ? { resumeCommand: formatResumeCommand(sessionId, filePath) } : {}),
    messages,
    redactedCount,
  };
}

export function createLocalStoreAdapter(config: LocalStoreAdapterConfig): WakeAdapter {
  const predicate = config.fileFilter ?? ((_p: string, name: string) =>
    (name.endsWith(".jsonl") || name.endsWith(".json")) &&
    !name.includes("settings") &&
    !name.includes("config") &&
    !name.includes("auth") &&
    !name.includes("credentials")
  );

  return {
    id: config.id,
    displayName: config.displayName,
    capabilities: {
      tier: "tier2",
      strategy: "filesystem",
      list: true,
      read: true,
      incrementalMtime: true,
      resumeCommand: Boolean(config.formatResumeCommand),
    },
    hasLocalStore(options) {
      return existingDirs(config.resolveDirs(options)).length > 0;
    },
    async list(options) {
      const dirs = existingDirs(config.resolveDirs(options));
      if (dirs.length === 0) {
        return { kind: "ok", value: [], partial: false };
      }

      const sinceMs = parseSinceMs(options?.since);
      const parsed: WakeTranscript[] = [];
      const seenIds = new Set<string>();

      for (const dir of dirs) {
        const files = walkSessionFiles(dir, predicate, {
          sinceMs,
          maxFiles: Math.max((options?.limit ?? 50) * 4, 200),
        });
        for (const f of files) {
          const t = parseGenericSessionFile(
            config.id,
            config.displayName,
            f.filePath,
            f.mtimeMs,
            f.birthtimeMs,
            config.formatResumeCommand,
            { redactSecrets: false }
          );
          if (!t || seenIds.has(t.id)) continue;
          seenIds.add(t.id);
          parsed.push(t);
        }
      }

      return { kind: "ok", value: summarizeAndFilter(parsed, options), partial: false };
    },
    async read(sessionId, options) {
      const dirs = existingDirs(config.resolveDirs(options));
      for (const dir of dirs) {
        const files = walkSessionFiles(dir, predicate);
        const direct = files.find((f) => path.basename(f.filePath).replace(/\.(jsonl|json)$/i, "") === sessionId);
        if (direct) {
          const t = parseGenericSessionFile(
            config.id,
            config.displayName,
            direct.filePath,
            direct.mtimeMs,
            direct.birthtimeMs,
            config.formatResumeCommand,
            options
          );
          if (t) return { kind: "ok", value: t, partial: false };
        }
        for (const f of files) {
          const t = parseGenericSessionFile(
            config.id,
            config.displayName,
            f.filePath,
            f.mtimeMs,
            f.birthtimeMs,
            config.formatResumeCommand,
            options
          );
          if (t && t.id === sessionId) return { kind: "ok", value: t, partial: false };
        }
      }
      return { kind: "not_found", reason: `${config.displayName} session '${sessionId}' was not found.` };
    },
  };
}

export function createLocalOrUnsupportedAdapter(config: {
  readonly id: KnownWakeRuntimeId;
  readonly displayName: string;
  readonly resolveDirs: (options?: Pick<ListWakesOptions, "env" | "homeDir">) => string[];
  readonly unsupportedReason: string;
}): WakeAdapter {
  return {
    id: config.id,
    displayName: config.displayName,
    capabilities: {
      tier: "tier3",
      strategy: "unsupported",
      list: false,
      read: false,
      incrementalMtime: false,
      resumeCommand: false,
      notes: config.unsupportedReason,
    },
    hasLocalStore(options) {
      return existingDirs(config.resolveDirs(options)).length > 0;
    },
    async list(options) {
      const dirs = existingDirs(config.resolveDirs(options));
      if (dirs.length === 0) {
        return {
          kind: "unsupported",
          code: "native_history_unavailable",
          reason: config.unsupportedReason,
        };
      }
      const sinceMs = parseSinceMs(options?.since);
      const parsed: WakeTranscript[] = [];
      for (const dir of dirs) {
        const files = walkSessionFiles(dir, (_p, name) => name.endsWith(".jsonl") || name.endsWith(".json"), { sinceMs });
        for (const f of files) {
          const t = parseGenericSessionFile(
            config.id,
            config.displayName,
            f.filePath,
            f.mtimeMs,
            f.birthtimeMs,
            undefined,
            { redactSecrets: false }
          );
          if (t) parsed.push(t);
        }
      }
      const summaries = summarizeAndFilter(parsed, options);
      if (summaries.length === 0) {
        return {
          kind: "unsupported",
          code: "native_history_unavailable",
          reason: config.unsupportedReason,
        };
      }
      return { kind: "ok", value: summaries, partial: true };
    },
    async read(sessionId, options) {
      const dirs = existingDirs(config.resolveDirs(options));
      for (const dir of dirs) {
        const files = walkSessionFiles(dir, (_p, name) => name.endsWith(".jsonl") || name.endsWith(".json"));
        for (const f of files) {
          const t = parseGenericSessionFile(
            config.id,
            config.displayName,
            f.filePath,
            f.mtimeMs,
            f.birthtimeMs,
            undefined,
            options
          );
          if (t && t.id === sessionId) return { kind: "ok", value: t, partial: false };
        }
      }
      return {
        kind: "unsupported",
        code: "native_history_unavailable",
        reason: config.unsupportedReason,
      };
    },
  };
}
