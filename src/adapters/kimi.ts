import * as path from "node:path";
import {
  cleanMessageText,
  countUserTurns,
  deriveTitle,
  extractTextAndTools,
  finalizeMessages,
  parseSinceMs,
  readJsonlRecords,
  readJsonObject,
  resolveEnv,
  resolveHome,
  toIsoString,
  walkSessionFiles,
} from "../normalize.js";
import type { ListWakesOptions, ReadWakeOptions, WakeAdapter, WakeMessage, WakeTranscript } from "../types.js";
import { existingDirs, summarizeAndFilter } from "./shared.js";

function kimiSessionRoots(options?: Pick<ListWakesOptions, "env" | "homeDir">): string[] {
  const home = resolveHome(options);
  const envHome = resolveEnv("KIMI_CODE_HOME", options);
  return existingDirs([
    ...(envHome ? [path.join(envHome, "sessions")] : []),
    path.join(home, ".kimi", "sessions"),
    path.join(home, ".kimi-code", "sessions"),
  ]);
}

function loadKimiWorkspaceMap(options?: Pick<ListWakesOptions, "env" | "homeDir">): Map<string, string> {
  const home = resolveHome(options);
  const envHome = resolveEnv("KIMI_CODE_HOME", options);
  const map = new Map<string, string>();
  const configCandidates = [
    ...(envHome ? [path.join(envHome, "kimi.json")] : []),
    path.join(home, ".kimi", "kimi.json"),
    path.join(home, ".kimi-code", "kimi.json"),
  ];
  for (const cfgPath of configCandidates) {
    const obj = readJsonObject(cfgPath);
    const workDirs = obj?.work_dirs;
    if (!Array.isArray(workDirs)) continue;
    for (const entry of workDirs) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      const dirPath = typeof rec.path === "string" ? rec.path : undefined;
      const hash = typeof rec.hash === "string" ? rec.hash : undefined;
      if (dirPath && hash) map.set(hash, dirPath);
    }
  }
  return map;
}

function parseKimiFile(
  filePath: string,
  sessionId: string,
  workspaceHint: string | undefined,
  mtimeMs: number,
  birthtimeMs: number,
  readOpts?: ReadWakeOptions
): WakeTranscript | null {
  const records = readJsonlRecords(filePath);
  if (records.length === 0) return null;

  let cwd = workspaceHint;
  let model: string | undefined;
  let startedAt: unknown;
  let updatedAt: unknown;
  const rawMessages: WakeMessage[] = [];

  for (const rec of records) {
    const ts = rec.timestamp ?? rec.created_at;
    if (ts !== undefined) {
      if (startedAt === undefined) startedAt = ts;
      updatedAt = ts;
    }
    if (!cwd && typeof rec.cwd === "string" && rec.cwd.trim()) cwd = rec.cwd.trim();
    if (!model && typeof rec.model === "string" && rec.model.trim()) model = rec.model.trim();

    if (rec.role === "user" || rec.role === "assistant") {
      const { text, toolsUsed } = extractTextAndTools(rec.content);
      if (text || toolsUsed.length > 0) {
        rawMessages.push({
          role: rec.role,
          text,
          ...(typeof ts === "string" ? { timestamp: ts } : {}),
          ...(toolsUsed.length > 0 ? { toolsUsed } : {}),
        });
      }
      continue;
    }

    const wireMsg = rec.message as Record<string, unknown> | undefined;
    if (wireMsg && typeof wireMsg === "object") {
      const mType = typeof wireMsg.type === "string" ? wireMsg.type : "";
      const payload = wireMsg.payload as Record<string, unknown> | undefined;
      if (mType === "TurnBegin" && payload) {
        const { text } = extractTextAndTools(payload.user_input);
        if (text) rawMessages.push({ role: "user", text, ...(typeof ts === "string" ? { timestamp: ts } : {}) });
      } else if (mType === "ContentPart" && payload && payload.type === "text" && typeof payload.text === "string") {
        const text = cleanMessageText(payload.text);
        if (text) rawMessages.push({ role: "assistant", text, ...(typeof ts === "string" ? { timestamp: ts } : {}) });
      }
    }
  }

  const { messages, redactedCount } = finalizeMessages(rawMessages, {
    includeToolNames: readOpts?.includeToolNames,
    redact: readOpts?.redactSecrets,
    maxMessages: readOpts?.maxMessages,
  });
  const turnCount = countUserTurns(messages);
  if (turnCount === 0) return null;

  return {
    id: sessionId,
    runtimeId: "kimi",
    runtimeName: "Kimi Code",
    title: deriveTitle(messages, `Kimi Session ${sessionId.slice(0, 8)}`),
    ...(cwd ? { cwd } : {}),
    ...(model ? { model } : {}),
    startedAt: toIsoString(startedAt, birthtimeMs),
    updatedAt: toIsoString(updatedAt, mtimeMs),
    turnCount,
    filePath,
    resumeCommand: `kimi --session ${sessionId}`,
    messages,
    redactedCount,
  };
}

function findKimiSessionFiles(options?: Pick<ListWakesOptions, "env" | "homeDir" | "since" | "limit">): Array<{
  sessionId: string;
  filePath: string;
  workspaceHint?: string;
  mtimeMs: number;
  birthtimeMs: number;
}> {
  const roots = kimiSessionRoots(options);
  const wsMap = loadKimiWorkspaceMap(options);
  const bySession = new Map<
    string,
    { sessionId: string; filePath: string; workspaceHint?: string; mtimeMs: number; birthtimeMs: number }
  >();

  for (const root of roots) {
    const files = walkSessionFiles(
      root,
      (_p, name) => name === "context.jsonl" || name === "wire.jsonl" || name.endsWith(".jsonl"),
      { maxDepth: 4, sinceMs: parseSinceMs(options?.since), maxFiles: Math.max((options?.limit ?? 50) * 6, 300) }
    );
    for (const f of files) {
      const parentName = path.basename(path.dirname(f.filePath));
      const grandParentName = path.basename(path.dirname(path.dirname(f.filePath)));
      const fileName = path.basename(f.filePath);
      const sessionId =
        fileName === "context.jsonl" || fileName === "wire.jsonl"
          ? parentName
          : path.basename(f.filePath, ".jsonl");
      const existing = bySession.get(sessionId);
      if (existing && path.basename(existing.filePath) === "context.jsonl" && fileName !== "context.jsonl") {
        continue;
      }
      bySession.set(sessionId, {
        sessionId,
        filePath: f.filePath,
        workspaceHint: wsMap.get(grandParentName) ?? wsMap.get(parentName),
        mtimeMs: f.mtimeMs,
        birthtimeMs: f.birthtimeMs,
      });
    }
  }

  return Array.from(bySession.values()).sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export const kimiWakeAdapter: WakeAdapter = {
  id: "kimi",
  displayName: "Kimi Code",
  capabilities: {
    tier: "tier1",
    strategy: "filesystem",
    list: true,
    read: true,
    incrementalMtime: true,
    resumeCommand: true,
  },
  hasLocalStore(options) {
    return kimiSessionRoots(options).length > 0;
  },
  async list(options) {
    const entries = findKimiSessionFiles(options);
    const parsed: WakeTranscript[] = [];
    for (const e of entries) {
      const t = parseKimiFile(e.filePath, e.sessionId, e.workspaceHint, e.mtimeMs, e.birthtimeMs, { redactSecrets: false });
      if (t) parsed.push(t);
    }
    return { kind: "ok", value: summarizeAndFilter(parsed, options), partial: false };
  },
  async read(sessionId, options) {
    const entries = findKimiSessionFiles(options);
    const match = entries.find((e) => e.sessionId === sessionId);
    if (!match) {
      return { kind: "not_found", reason: `Kimi Code session '${sessionId}' was not found.` };
    }
    const t = parseKimiFile(match.filePath, match.sessionId, match.workspaceHint, match.mtimeMs, match.birthtimeMs, options);
    if (!t) return { kind: "not_found", reason: `Kimi Code session '${sessionId}' has no readable turns.` };
    return { kind: "ok", value: t, partial: false };
  },
};
