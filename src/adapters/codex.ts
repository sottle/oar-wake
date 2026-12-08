import * as fs from "node:fs";
import * as path from "node:path";
import {
  cleanMessageText,
  countUserTurns,
  deriveTitle,
  extractTextAndTools,
  finalizeMessages,
  parseSinceMs,
  readJsonlRecords,
  resolveEnv,
  resolveHome,
  toIsoString,
  walkSessionFiles,
} from "../normalize.js";
import type { ListWakesOptions, ReadWakeOptions, WakeAdapter, WakeMessage, WakeTranscript } from "../types.js";
import { summarizeAndFilter } from "./shared.js";

function codexSessionsDir(options?: Pick<ListWakesOptions, "env" | "homeDir">): string {
  const override = resolveEnv("CODEX_HOME", options);
  const root = override ?? path.join(resolveHome(options), ".codex");
  return path.join(root, "sessions");
}

function parseCodexFile(
  filePath: string,
  mtimeMs: number,
  birthtimeMs: number,
  readOpts?: ReadWakeOptions
): WakeTranscript | null {
  const records = readJsonlRecords(filePath);
  if (records.length === 0) return null;

  let sessionId = path.basename(filePath, ".jsonl");
  let cwd: string | undefined;
  let model: string | undefined;
  let startedAt: unknown;
  let updatedAt: unknown;
  const rawMessages: WakeMessage[] = [];
  let sawResponseItemMessages = false;

  for (const rec of records) {
    const ts = rec.timestamp;
    if (ts !== undefined) {
      if (startedAt === undefined) startedAt = ts;
      updatedAt = ts;
    }
    const type = typeof rec.type === "string" ? rec.type : "";
    const payload = rec.payload && typeof rec.payload === "object" ? (rec.payload as Record<string, unknown>) : undefined;

    if (type === "session_meta" && payload) {
      if (typeof payload.id === "string" && payload.id.trim()) sessionId = payload.id.trim();
      if (typeof payload.cwd === "string" && payload.cwd.trim()) cwd = payload.cwd.trim();
      if (payload.timestamp !== undefined && startedAt === undefined) startedAt = payload.timestamp;
      continue;
    }
    if (type === "turn_context" && payload) {
      if (!cwd && typeof payload.cwd === "string" && payload.cwd.trim()) cwd = payload.cwd.trim();
      if (!model && typeof payload.model === "string" && payload.model.trim()) model = payload.model.trim();
      continue;
    }
    if (type === "response_item" && payload) {
      const pType = typeof payload.type === "string" ? payload.type : "";
      if (pType === "message") {
        const roleRaw = typeof payload.role === "string" ? payload.role : "";
        if (roleRaw === "user" || roleRaw === "assistant") {
          const { text, toolsUsed } = extractTextAndTools(payload.content);
          if (text || toolsUsed.length > 0) {
            sawResponseItemMessages = true;
            rawMessages.push({
              role: roleRaw,
              text,
              ...(typeof ts === "string" ? { timestamp: ts } : {}),
              ...(toolsUsed.length > 0 ? { toolsUsed } : {}),
            });
          }
        }
      } else if (pType === "function_call" && typeof payload.name === "string") {
        rawMessages.push({
          role: "assistant",
          text: "",
          ...(typeof ts === "string" ? { timestamp: ts } : {}),
          toolsUsed: [payload.name],
        });
      }
      continue;
    }
    if (type === "event_msg" && payload && !sawResponseItemMessages) {
      const pType = typeof payload.type === "string" ? payload.type : "";
      if (pType === "user_message" && typeof payload.message === "string") {
        const text = cleanMessageText(payload.message);
        if (text) rawMessages.push({ role: "user", text, ...(typeof ts === "string" ? { timestamp: ts } : {}) });
      } else if (pType === "agent_message" && typeof payload.message === "string") {
        const text = cleanMessageText(payload.message);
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
    runtimeId: "codex",
    runtimeName: "Codex",
    title: deriveTitle(messages, `Codex Session ${sessionId.slice(0, 8)}`),
    ...(cwd ? { cwd } : {}),
    ...(model ? { model } : {}),
    startedAt: toIsoString(startedAt, birthtimeMs),
    updatedAt: toIsoString(updatedAt, mtimeMs),
    turnCount,
    filePath,
    resumeCommand: `codex resume ${sessionId}`,
    messages,
    redactedCount,
  };
}

export const codexWakeAdapter: WakeAdapter = {
  id: "codex",
  displayName: "Codex",
  capabilities: {
    tier: "tier1",
    strategy: "filesystem",
    list: true,
    read: true,
    incrementalMtime: true,
    resumeCommand: true,
  },
  hasLocalStore(options) {
    return fs.existsSync(codexSessionsDir(options));
  },
  async list(options) {
    const dir = codexSessionsDir(options);
    if (!fs.existsSync(dir)) return { kind: "ok", value: [], partial: false };
    const files = walkSessionFiles(dir, (_p, name) => name.endsWith(".jsonl"), {
      sinceMs: parseSinceMs(options?.since),
      maxFiles: Math.max((options?.limit ?? 50) * 4, 200),
    });
    const parsed: WakeTranscript[] = [];
    for (const f of files) {
      const t = parseCodexFile(f.filePath, f.mtimeMs, f.birthtimeMs, { redactSecrets: false });
      if (t) parsed.push(t);
    }
    return { kind: "ok", value: summarizeAndFilter(parsed, options), partial: false };
  },
  async read(sessionId, options) {
    const dir = codexSessionsDir(options);
    if (!fs.existsSync(dir)) {
      return { kind: "not_found", reason: `Codex sessions directory not found at ${dir}.` };
    }
    const files = walkSessionFiles(dir, (_p, name) => name.endsWith(".jsonl"));
    const likely = files.find((f) => path.basename(f.filePath).includes(sessionId));
    if (likely) {
      const t = parseCodexFile(likely.filePath, likely.mtimeMs, likely.birthtimeMs, options);
      if (t && (t.id === sessionId || path.basename(likely.filePath, ".jsonl") === sessionId)) {
        return { kind: "ok", value: t, partial: false };
      }
    }
    for (const f of files) {
      const t = parseCodexFile(f.filePath, f.mtimeMs, f.birthtimeMs, options);
      if (t && t.id === sessionId) return { kind: "ok", value: t, partial: false };
    }
    return { kind: "not_found", reason: `Codex session '${sessionId}' was not found.` };
  },
};
