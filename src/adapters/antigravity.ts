import * as fs from "node:fs";
import * as path from "node:path";
import {
  cleanMessageText,
  countUserTurns,
  deriveTitle,
  finalizeMessages,
  parseGenericRecords,
  parseSinceMs,
  readJsonlRecords,
  resolveEnv,
  resolveHome,
  toIsoString,
  walkSessionFiles,
} from "../normalize.js";
import type { ListWakesOptions, ReadWakeOptions, WakeAdapter, WakeMessage, WakeTranscript } from "../types.js";
import { summarizeAndFilter } from "./shared.js";

function antigravityBrainDir(options?: Pick<ListWakesOptions, "env" | "homeDir">): string {
  const override = resolveEnv("GEMINI_HOME", options);
  const geminiRoot = override ?? path.join(resolveHome(options), ".gemini");
  return path.join(geminiRoot, "antigravity-cli", "brain");
}

function parseAntigravityRecords(records: readonly Record<string, unknown>[]): {
  cwd?: string;
  model?: string;
  startedAt?: unknown;
  updatedAt?: unknown;
  messages: WakeMessage[];
} {
  // Check if this is Antigravity's native step schema (`type: "USER_INPUT" | "PLANNER_RESPONSE" | "GENERIC" | "SYSTEM_MESSAGE"`)
  const usesNativeStepSchema = records.some(
    (r) => r.type === "USER_INPUT" || r.type === "PLANNER_RESPONSE" || r.source === "USER_EXPLICIT"
  );
  if (!usesNativeStepSchema) {
    return parseGenericRecords(records);
  }

  let model: string | undefined;
  let startedAt: unknown;
  let updatedAt: unknown;
  const messages: WakeMessage[] = [];

  for (const rec of records) {
    const ts = rec.created_at ?? rec.timestamp;
    if (ts !== undefined) {
      if (startedAt === undefined) startedAt = ts;
      updatedAt = ts;
    }
    if (!model && typeof rec.model === "string" && rec.model.trim()) {
      model = rec.model.trim();
    }

    const type = typeof rec.type === "string" ? rec.type : "";
    const source = typeof rec.source === "string" ? rec.source : "";

    // Explicitly skip raw tool execution outputs and system messages
    if (type === "GENERIC" || type === "SYSTEM_MESSAGE" || source === "SYSTEM") {
      continue;
    }

    if (type === "USER_INPUT" || source === "USER_EXPLICIT") {
      const text = typeof rec.content === "string" ? cleanMessageText(rec.content) : "";
      if (text) {
        messages.push({
          role: "user",
          text,
          ...(typeof ts === "string" ? { timestamp: ts } : {}),
        });
      }
      continue;
    }

    if (type === "PLANNER_RESPONSE" || source === "MODEL") {
      const text = typeof rec.content === "string" ? cleanMessageText(rec.content) : "";
      const tools: string[] = [];
      if (Array.isArray(rec.tool_calls)) {
        for (const call of rec.tool_calls) {
          if (call && typeof call === "object" && typeof (call as any).name === "string") {
            tools.push((call as any).name);
          }
        }
      }
      if (text || tools.length > 0) {
        messages.push({
          role: "assistant",
          text,
          ...(typeof ts === "string" ? { timestamp: ts } : {}),
          ...(tools.length > 0 ? { toolsUsed: tools } : {}),
        });
      }
    }
  }

  return { model, startedAt, updatedAt, messages };
}

function parseAntigravityTranscript(
  filePath: string,
  conversationId: string,
  mtimeMs: number,
  birthtimeMs: number,
  readOpts?: ReadWakeOptions
): WakeTranscript | null {
  const records = readJsonlRecords(filePath);
  if (records.length === 0) return null;

  const parsed = parseAntigravityRecords(records);
  const { messages, redactedCount } = finalizeMessages(parsed.messages, {
    includeToolNames: readOpts?.includeToolNames,
    redact: readOpts?.redactSecrets,
    maxMessages: readOpts?.maxMessages,
  });
  const turnCount = countUserTurns(messages);
  if (turnCount === 0) return null;

  return {
    id: conversationId,
    runtimeId: "antigravity",
    runtimeName: "Antigravity",
    title: deriveTitle(messages, `Antigravity ${conversationId.slice(0, 8)}`),
    ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
    ...(parsed.model ? { model: parsed.model } : {}),
    startedAt: toIsoString(parsed.startedAt, birthtimeMs),
    updatedAt: toIsoString(parsed.updatedAt, mtimeMs),
    turnCount,
    filePath,
    resumeCommand: `agy --resume ${conversationId}`,
    messages,
    redactedCount,
  };
}

export const antigravityWakeAdapter: WakeAdapter = {
  id: "antigravity",
  displayName: "Antigravity",
  capabilities: {
    tier: "tier1",
    strategy: "filesystem",
    list: true,
    read: true,
    incrementalMtime: true,
    resumeCommand: true,
  },
  hasLocalStore(options) {
    return fs.existsSync(antigravityBrainDir(options));
  },
  async list(options) {
    const dir = antigravityBrainDir(options);
    if (!fs.existsSync(dir)) return { kind: "ok", value: [], partial: false };
    const files = walkSessionFiles(
      dir,
      (_fullPath, name) => name === "transcript.jsonl",
      { maxDepth: 4, sinceMs: parseSinceMs(options?.since), maxFiles: Math.max((options?.limit ?? 50) * 4, 200) }
    );
    const parsed: WakeTranscript[] = [];
    for (const f of files) {
      const rel = path.relative(dir, f.filePath);
      const convId = rel.split(path.sep)[0] ?? path.basename(path.dirname(f.filePath));
      const t = parseAntigravityTranscript(f.filePath, convId, f.mtimeMs, f.birthtimeMs, { redactSecrets: false });
      if (t) parsed.push(t);
    }
    return { kind: "ok", value: summarizeAndFilter(parsed, options), partial: false };
  },
  async read(sessionId, options) {
    const dir = antigravityBrainDir(options);
    const candidate = path.join(dir, sessionId, ".system_generated", "logs", "transcript.jsonl");
    if (!fs.existsSync(candidate)) {
      return { kind: "not_found", reason: `Antigravity session '${sessionId}' was not found.` };
    }
    const stat = fs.statSync(candidate);
    const t = parseAntigravityTranscript(candidate, sessionId, stat.mtimeMs, stat.birthtimeMs || stat.mtimeMs, options);
    if (!t) return { kind: "not_found", reason: `Antigravity session '${sessionId}' has no readable turns.` };
    return { kind: "ok", value: t, partial: false };
  },
};
