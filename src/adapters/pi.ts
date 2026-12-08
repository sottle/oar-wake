import * as fs from "node:fs";
import * as path from "node:path";
import {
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

function piSessionsDir(options?: Pick<ListWakesOptions, "env" | "homeDir">): string {
  const override = resolveEnv("PI_CODING_AGENT_DIR", options) ?? resolveEnv("PI_AGENT_DIR", options);
  const root = override ?? path.join(resolveHome(options), ".pi", "agent");
  return path.join(root, "sessions");
}

function parsePiFile(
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

  for (const rec of records) {
    if (rec.timestamp !== undefined) {
      if (startedAt === undefined) startedAt = rec.timestamp;
      updatedAt = rec.timestamp;
    }
    const type = typeof rec.type === "string" ? rec.type : "";
    if (type === "session") {
      if (typeof rec.id === "string" && rec.id.trim()) sessionId = rec.id.trim();
      if (typeof rec.cwd === "string" && rec.cwd.trim()) cwd = rec.cwd.trim();
      continue;
    }
    if (type === "model_change" && typeof rec.modelId === "string" && rec.modelId.trim()) {
      model = rec.modelId.trim();
      continue;
    }
    if (type === "message") {
      const msg = rec.message as Record<string, unknown> | undefined;
      if (!msg || typeof msg !== "object") continue;
      const role = msg.role === "user" || msg.role === "assistant" ? msg.role : null;
      if (!role) continue;
      if (!model && typeof msg.model === "string" && msg.model.trim()) model = msg.model.trim();
      const { text, toolsUsed } = extractTextAndTools(msg.content);
      if (!text && toolsUsed.length === 0) continue;
      rawMessages.push({
        role,
        text,
        ...(typeof rec.timestamp === "string" ? { timestamp: rec.timestamp } : {}),
        ...(toolsUsed.length > 0 ? { toolsUsed } : {}),
      });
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
    runtimeId: "pi",
    runtimeName: "Pi",
    title: deriveTitle(messages, `Pi Session ${sessionId.slice(0, 8)}`),
    ...(cwd ? { cwd } : {}),
    ...(model ? { model } : {}),
    startedAt: toIsoString(startedAt, birthtimeMs),
    updatedAt: toIsoString(updatedAt, mtimeMs),
    turnCount,
    filePath,
    resumeCommand: `pi --session "${filePath}"`,
    messages,
    redactedCount,
  };
}

export const piWakeAdapter: WakeAdapter = {
  id: "pi",
  displayName: "Pi",
  capabilities: {
    tier: "tier1",
    strategy: "filesystem",
    list: true,
    read: true,
    incrementalMtime: true,
    resumeCommand: true,
  },
  hasLocalStore(options) {
    return fs.existsSync(piSessionsDir(options));
  },
  async list(options) {
    const dir = piSessionsDir(options);
    if (!fs.existsSync(dir)) return { kind: "ok", value: [], partial: false };
    const files = walkSessionFiles(dir, (_p, name) => name.endsWith(".jsonl"), {
      sinceMs: parseSinceMs(options?.since),
      maxFiles: Math.max((options?.limit ?? 50) * 4, 200),
    });
    const parsed: WakeTranscript[] = [];
    for (const f of files) {
      const t = parsePiFile(f.filePath, f.mtimeMs, f.birthtimeMs, { redactSecrets: false });
      if (t) parsed.push(t);
    }
    return { kind: "ok", value: summarizeAndFilter(parsed, options), partial: false };
  },
  async read(sessionId, options) {
    const dir = piSessionsDir(options);
    if (!fs.existsSync(dir)) {
      return { kind: "not_found", reason: `Pi sessions directory not found at ${dir}.` };
    }
    const files = walkSessionFiles(dir, (_p, name) => name.endsWith(".jsonl"));
    for (const f of files) {
      const t = parsePiFile(f.filePath, f.mtimeMs, f.birthtimeMs, options);
      if (t && (t.id === sessionId || path.basename(f.filePath, ".jsonl") === sessionId)) {
        return { kind: "ok", value: t, partial: false };
      }
    }
    return { kind: "not_found", reason: `Pi session '${sessionId}' was not found.` };
  },
};
