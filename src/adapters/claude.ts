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

function claudeProjectsDir(options?: Pick<ListWakesOptions, "env" | "homeDir">): string {
  const override = resolveEnv("CLAUDE_CONFIG_DIR", options);
  const root = override ?? path.join(resolveHome(options), ".claude");
  return path.join(root, "projects");
}

function parseClaudeFile(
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
    if (rec.isSidechain === true || rec.isMeta === true) continue;
    if (typeof rec.sessionId === "string" && rec.sessionId.trim()) {
      sessionId = rec.sessionId.trim();
    }
    if (!cwd && typeof rec.cwd === "string" && rec.cwd.trim()) {
      cwd = rec.cwd.trim();
    }
    if (rec.timestamp !== undefined) {
      if (startedAt === undefined) startedAt = rec.timestamp;
      updatedAt = rec.timestamp;
    }

    const type = typeof rec.type === "string" ? rec.type : "";
    if (type !== "user" && type !== "assistant") continue;
    const msg = rec.message as Record<string, unknown> | undefined;
    if (!msg || typeof msg !== "object") continue;

    if (!model && typeof msg.model === "string" && msg.model.trim()) {
      model = msg.model.trim();
    }
    const { text, toolsUsed } = extractTextAndTools(msg.content);
    if (!text && toolsUsed.length === 0) continue;
    rawMessages.push({
      role: type,
      text,
      ...(typeof rec.timestamp === "string" ? { timestamp: rec.timestamp } : {}),
      ...(toolsUsed.length > 0 ? { toolsUsed } : {}),
    });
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
    runtimeId: "claude",
    runtimeName: "Claude Code",
    title: deriveTitle(messages, `Claude Session ${sessionId.slice(0, 8)}`),
    ...(cwd ? { cwd } : {}),
    ...(model ? { model } : {}),
    startedAt: toIsoString(startedAt, birthtimeMs),
    updatedAt: toIsoString(updatedAt, mtimeMs),
    turnCount,
    filePath,
    resumeCommand: `claude --resume ${sessionId}`,
    messages,
    redactedCount,
  };
}

export const claudeWakeAdapter: WakeAdapter = {
  id: "claude",
  displayName: "Claude Code",
  capabilities: {
    tier: "tier1",
    strategy: "filesystem",
    list: true,
    read: true,
    incrementalMtime: true,
    resumeCommand: true,
  },
  hasLocalStore(options) {
    return fs.existsSync(claudeProjectsDir(options));
  },
  async list(options) {
    const dir = claudeProjectsDir(options);
    if (!fs.existsSync(dir)) {
      return { kind: "ok", value: [], partial: false };
    }
    const files = walkSessionFiles(
      dir,
      (fullPath, name) =>
        name.endsWith(".jsonl") &&
        !name.startsWith("agent-") &&
        !fullPath.includes(`${path.sep}subagents${path.sep}`),
      { sinceMs: parseSinceMs(options?.since), maxFiles: Math.max((options?.limit ?? 50) * 4, 200) }
    );
    const parsed: WakeTranscript[] = [];
    for (const f of files) {
      const t = parseClaudeFile(f.filePath, f.mtimeMs, f.birthtimeMs, { redactSecrets: false });
      if (t) parsed.push(t);
    }
    return { kind: "ok", value: summarizeAndFilter(parsed, options), partial: false };
  },
  async read(sessionId, options) {
    const dir = claudeProjectsDir(options);
    if (!fs.existsSync(dir)) {
      return { kind: "not_found", reason: `Claude Code projects directory not found at ${dir}.` };
    }
    const files = walkSessionFiles(dir, (_p, name) => name.endsWith(".jsonl") && !name.startsWith("agent-"));
    const direct = files.find((f) => path.basename(f.filePath, ".jsonl") === sessionId);
    if (direct) {
      const t = parseClaudeFile(direct.filePath, direct.mtimeMs, direct.birthtimeMs, options);
      if (t) return { kind: "ok", value: t, partial: false };
    }
    for (const f of files) {
      const t = parseClaudeFile(f.filePath, f.mtimeMs, f.birthtimeMs, options);
      if (t && t.id === sessionId) {
        return { kind: "ok", value: t, partial: false };
      }
    }
    return { kind: "not_found", reason: `Claude Code session '${sessionId}' was not found.` };
  },
};
