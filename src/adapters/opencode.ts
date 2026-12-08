import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  cleanMessageText,
  countUserTurns,
  deriveTitle,
  extractTextAndTools,
  finalizeMessages,
  parseSinceMs,
  readJsonObject,
  resolveEnv,
  resolveHome,
  toIsoString,
  walkSessionFiles,
} from "../normalize.js";
import type { ListWakesOptions, ReadWakeOptions, WakeAdapter, WakeMessage, WakeTranscript } from "../types.js";
import { existingDirs, summarizeAndFilter } from "./shared.js";

function opencodeStorageDirs(options?: Pick<ListWakesOptions, "env" | "homeDir">): string[] {
  const home = resolveHome(options);
  const xdg = resolveEnv("XDG_DATA_HOME", options);
  return existingDirs([
    ...(xdg ? [path.join(xdg, "opencode", "storage")] : []),
    path.join(home, ".local", "share", "opencode", "storage"),
    path.join(home, "Library", "Application Support", "opencode", "storage"),
  ]);
}

function readOpencodeSessionFromStorage(
  storageRoot: string,
  sessionFile: string,
  mtimeMs: number,
  birthtimeMs: number,
  readOpts?: ReadWakeOptions
): WakeTranscript | null {
  const meta = readJsonObject(sessionFile);
  if (!meta) return null;

  const sessionId =
    typeof meta.id === "string" && meta.id.trim()
      ? meta.id.trim()
      : path.basename(sessionFile, ".json");
  const titleRaw = typeof meta.title === "string" ? meta.title.trim() : undefined;
  const cwd = typeof meta.directory === "string" ? meta.directory.trim() : undefined;
  const timeObj = meta.time as Record<string, unknown> | undefined;
  const created = timeObj?.created ?? meta.createdAt;
  const updated = timeObj?.updated ?? meta.updatedAt;

  const msgDir = path.join(storageRoot, "message", sessionId);
  const msgFiles = walkSessionFiles(msgDir, (_p, name) => name.endsWith(".json"), { maxDepth: 2 });
  const msgRecords = msgFiles
    .map((f) => ({ file: f, data: readJsonObject(f.filePath) }))
    .filter((x): x is { file: typeof x.file; data: Record<string, unknown> } => x.data !== null);

  msgRecords.sort((a, b) => {
    const ta = Number((a.data.time as any)?.created ?? a.file.birthtimeMs);
    const tb = Number((b.data.time as any)?.created ?? b.file.birthtimeMs);
    return ta - tb;
  });

  let model: string | undefined;
  const rawMessages: WakeMessage[] = [];

  for (const { data: msg } of msgRecords) {
    const role = msg.role === "user" || msg.role === "assistant" ? msg.role : null;
    if (!role) continue;
    if (!model && typeof msg.modelID === "string" && msg.modelID.trim()) {
      model = msg.modelID.trim();
    }
    const msgId = typeof msg.id === "string" ? msg.id : "";
    const partsDir = msgId ? path.join(storageRoot, "part", msgId) : "";
    const partFiles =
      partsDir && fs.existsSync(partsDir)
        ? walkSessionFiles(partsDir, (_p, name) => name.endsWith(".json"), { maxDepth: 2 })
        : [];

    const textChunks: string[] = [];
    const tools = new Set<string>();

    if (partFiles.length > 0) {
      partFiles.sort((a, b) => a.filePath.localeCompare(b.filePath));
      for (const pf of partFiles) {
        const part = readJsonObject(pf.filePath);
        if (!part) continue;
        if (part.type === "text" && typeof part.text === "string") {
          const cleaned = cleanMessageText(part.text);
          if (cleaned) textChunks.push(cleaned);
        } else if (part.type === "tool" && typeof part.tool === "string") {
          tools.add(part.tool);
        }
      }
    } else if (msg.content !== undefined) {
      const ext = extractTextAndTools(msg.content);
      if (ext.text) textChunks.push(ext.text);
      for (const t of ext.toolsUsed) tools.add(t);
    }

    const combined = textChunks.join("\n\n").trim();
    if (!combined && tools.size === 0) continue;
    const msgTs = (msg.time as any)?.created;
    rawMessages.push({
      role,
      text: combined,
      ...(msgTs !== undefined ? { timestamp: toIsoString(msgTs, mtimeMs) } : {}),
      ...(tools.size > 0 ? { toolsUsed: Array.from(tools) } : {}),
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
    runtimeId: "opencode",
    runtimeName: "OpenCode",
    title: titleRaw && titleRaw.length > 0 ? titleRaw : deriveTitle(messages, `OpenCode ${sessionId.slice(0, 8)}`),
    ...(cwd ? { cwd } : {}),
    ...(model ? { model } : {}),
    startedAt: toIsoString(created, birthtimeMs),
    updatedAt: toIsoString(updated, mtimeMs),
    turnCount,
    filePath: sessionFile,
    resumeCommand: `opencode --session ${sessionId}`,
    messages,
    redactedCount,
  };
}

function tryOpencodeCliExport(sessionId: string, readOpts?: ReadWakeOptions): WakeTranscript | null {
  const bin = resolveEnv("OPENCODE_BIN", readOpts) ?? "opencode";
  try {
    const out = execFileSync(bin, ["export", sessionId, "--sanitize"], {
      encoding: "utf8",
      timeout: 8_000,
      stdio: ["ignore", "pipe", "ignore"],
      env: readOpts?.env ?? process.env,
    });
    const parsed = JSON.parse(out) as Record<string, unknown>;
    const info = parsed.info && typeof parsed.info === "object" ? (parsed.info as Record<string, unknown>) : parsed;
    const msgs = Array.isArray(parsed.messages) ? parsed.messages : [];
    const rawMessages: WakeMessage[] = [];
    for (const m of msgs) {
      if (!m || typeof m !== "object") continue;
      const rec = m as Record<string, unknown>;
      const mInfo = rec.info && typeof rec.info === "object" ? (rec.info as Record<string, unknown>) : rec;
      const role = mInfo.role === "user" || mInfo.role === "assistant" ? mInfo.role : null;
      if (!role) continue;
      const { text, toolsUsed } = extractTextAndTools(rec.parts ?? rec.content);
      if (!text && toolsUsed.length === 0) continue;
      rawMessages.push({ role, text, ...(toolsUsed.length > 0 ? { toolsUsed } : {}) });
    }
    const { messages, redactedCount } = finalizeMessages(rawMessages, {
      includeToolNames: readOpts?.includeToolNames,
      redact: readOpts?.redactSecrets,
      maxMessages: readOpts?.maxMessages,
    });
    const turnCount = countUserTurns(messages);
    if (turnCount === 0) return null;
    const nowMs = Date.now();
    return {
      id: sessionId,
      runtimeId: "opencode",
      runtimeName: "OpenCode",
      title: typeof info.title === "string" && info.title.trim() ? info.title.trim() : deriveTitle(messages),
      ...(typeof info.directory === "string" ? { cwd: info.directory } : {}),
      startedAt: toIsoString((info.time as any)?.created, nowMs),
      updatedAt: toIsoString((info.time as any)?.updated, nowMs),
      turnCount,
      resumeCommand: `opencode --session ${sessionId}`,
      messages,
      redactedCount,
    };
  } catch {
    return null;
  }
}

export const opencodeWakeAdapter: WakeAdapter = {
  id: "opencode",
  displayName: "OpenCode",
  capabilities: {
    tier: "tier1",
    strategy: "filesystem",
    list: true,
    read: true,
    incrementalMtime: true,
    resumeCommand: true,
  },
  hasLocalStore(options) {
    return opencodeStorageDirs(options).length > 0;
  },
  async list(options) {
    const roots = opencodeStorageDirs(options);
    if (roots.length === 0) return { kind: "ok", value: [], partial: false };
    const parsed: WakeTranscript[] = [];
    for (const root of roots) {
      const sessionDir = path.join(root, "session");
      const files = walkSessionFiles(sessionDir, (_p, name) => name.endsWith(".json"), {
        sinceMs: parseSinceMs(options?.since),
        maxFiles: Math.max((options?.limit ?? 50) * 4, 200),
      });
      for (const f of files) {
        const t = readOpencodeSessionFromStorage(root, f.filePath, f.mtimeMs, f.birthtimeMs, { redactSecrets: false });
        if (t) parsed.push(t);
      }
    }
    return { kind: "ok", value: summarizeAndFilter(parsed, options), partial: false };
  },
  async read(sessionId, options) {
    for (const root of opencodeStorageDirs(options)) {
      const files = walkSessionFiles(path.join(root, "session"), (_p, name) => name.endsWith(".json"));
      const match = files.find((f) => path.basename(f.filePath, ".json") === sessionId);
      if (match) {
        const t = readOpencodeSessionFromStorage(root, match.filePath, match.mtimeMs, match.birthtimeMs, options);
        if (t) return { kind: "ok", value: t, partial: false };
      }
    }
    const viaCli = tryOpencodeCliExport(sessionId, options);
    if (viaCli) return { kind: "ok", value: viaCli, partial: false };
    return { kind: "not_found", reason: `OpenCode session '${sessionId}' was not found.` };
  },
};
