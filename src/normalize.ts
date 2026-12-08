import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ListWakesOptions, WakeMessage } from "./types.js";

export function resolveHome(options?: Pick<ListWakesOptions, "env" | "homeDir">): string {
  if (options?.homeDir && options.homeDir.trim().length > 0) {
    return options.homeDir;
  }
  const envHome = options?.env?.HOME ?? options?.env?.USERPROFILE;
  if (envHome && envHome.trim().length > 0) {
    return envHome;
  }
  return os.homedir();
}

export function resolveEnv(key: string, options?: Pick<ListWakesOptions, "env">): string | undefined {
  const val = options?.env ? options.env[key] : process.env[key];
  return val && val.trim().length > 0 ? val.trim() : undefined;
}

export function parseSinceMs(since?: Date | string): number | null {
  if (!since) return null;
  if (since instanceof Date) {
    const t = since.getTime();
    return Number.isFinite(t) ? t : null;
  }
  const t = Date.parse(since);
  return Number.isFinite(t) ? t : null;
}

export function toIsoString(input: unknown, fallbackMs: number): string {
  if (typeof input === "number" && Number.isFinite(input)) {
    const ms = input < 1e12 ? input * 1000 : input;
    return new Date(ms).toISOString();
  }
  if (typeof input === "string" && input.trim().length > 0) {
    const parsed = Date.parse(input);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date(fallbackMs).toISOString();
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(Bearer\s+)[A-Za-z0-9._~+/-]{24,}=*/g,
];

export function redactSecrets(input: string): { text: string; count: number } {
  let text = input;
  let count = 0;
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    text = text.replace(pattern, (match, prefix?: string) => {
      count += 1;
      if (typeof prefix === "string" && prefix.startsWith("Bearer")) {
        return `${prefix}[REDACTED]`;
      }
      return "[REDACTED]";
    });
  }
  return { text, count };
}

const AUTOMATED_PROMPT_MARKERS: readonly string[] = [
  "Respond with STRICT JSON ONLY",
  "Return STRICT JSON ARRAY ONLY",
  "Return STRICT JSON ONLY",
  "Analyze this arXiv research paper through a practical SOFTWARE ENGINEERING lens",
  "Analyze the following saved item and respond with STRICT JSON ONLY",
  "You are Sottle",
  "sottle-deepdive-",
  "Synthesize 3 concrete",
  "name these clusters",
];

/**
 * Detects automated / headless one-shot harness sessions (such as Sottle's own L2 curation,
 * search reranking, Deep Dive, and Pair synthesis calls) so an archive does not ingest its own loop.
 */
export function isAutomatedSession(firstUserText: string, cwd?: string, turnCount?: number): boolean {
  if (cwd && cwd.includes("sottle-deepdive-")) {
    return true;
  }
  const head = firstUserText.slice(0, 1200);
  for (const marker of AUTOMATED_PROMPT_MARKERS) {
    if (head.includes(marker)) {
      return true;
    }
  }
  // Pure single-turn JSON schema extraction prompts
  if ((turnCount ?? 1) <= 1 && /STRICT JSON/i.test(head) && head.includes("{")) {
    return true;
  }
  return false;
}

export function cleanMessageText(raw: string): string {
  return raw
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, "")
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, "")
    .replace(/<CONTEXT_SUMMARY>[\s\S]*?<\/CONTEXT_SUMMARY>/gi, "")
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "")
    .replace(/<USER_REQUEST>\s*/gi, "")
    .replace(/\s*<\/USER_REQUEST>/gi, "")
    .replace(/\r\n/g, "\n")
    .trim();
}

export function extractTextAndTools(content: unknown): { text: string; toolsUsed: string[] } {
  if (typeof content === "string") {
    return { text: cleanMessageText(content), toolsUsed: [] };
  }
  if (!Array.isArray(content)) {
    if (content && typeof content === "object") {
      const obj = content as Record<string, unknown>;
      if (typeof obj.text === "string") {
        return { text: cleanMessageText(obj.text), toolsUsed: [] };
      }
      if (Array.isArray(obj.parts)) {
        return extractTextAndTools(obj.parts);
      }
    }
    return { text: "", toolsUsed: [] };
  }

  const textParts: string[] = [];
  const tools = new Set<string>();

  for (const block of content) {
    if (typeof block === "string") {
      const cleaned = cleanMessageText(block);
      if (cleaned) textParts.push(cleaned);
      continue;
    }
    if (!block || typeof block !== "object") continue;
    const rec = block as Record<string, unknown>;
    const type = typeof rec.type === "string" ? rec.type : "";

    if (
      type === "tool_use" ||
      type === "function_call" ||
      type === "toolCall" ||
      type === "tool_call"
    ) {
      const name = (typeof rec.name === "string" && rec.name) ||
        (typeof (rec.function as any)?.name === "string" && (rec.function as any).name) ||
        "";
      if (name) tools.add(name);
      continue;
    }

    // Explicitly skip verbose tool outputs and raw thinking traces
    if (
      type === "tool_result" ||
      type === "toolResult" ||
      type === "thinking" ||
      type === "reasoning" ||
      type === "function_call_output"
    ) {
      continue;
    }

    if (typeof rec.text === "string") {
      const cleaned = cleanMessageText(rec.text);
      if (cleaned) textParts.push(cleaned);
    } else if (typeof rec.content === "string" && (type === "text" || type === "output_text" || type === "input_text" || !type)) {
      const cleaned = cleanMessageText(rec.content);
      if (cleaned) textParts.push(cleaned);
    }
  }

  return {
    text: textParts.join("\n\n").trim(),
    toolsUsed: Array.from(tools),
  };
}

export function deriveTitle(messages: readonly WakeMessage[], fallback = "Untitled Session"): string {
  const firstUser = messages.find((m) => m.role === "user" && m.text.trim().length > 0);
  if (!firstUser) return fallback;
  const firstLine = firstUser.text
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find((line) => line.length > 0 && !line.startsWith("```"));
  const candidate = (firstLine ?? firstUser.text).replace(/\s+/g, " ").trim();
  if (!candidate) return fallback;
  return candidate.length > 110 ? `${candidate.slice(0, 107).trimEnd()}…` : candidate;
}

export interface WalkedFile {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly birthtimeMs: number;
  readonly size: number;
}

export function walkSessionFiles(
  rootDir: string,
  predicate: (filePath: string, name: string) => boolean,
  options?: { maxDepth?: number; maxFiles?: number; sinceMs?: number | null }
): WalkedFile[] {
  if (!fs.existsSync(rootDir)) return [];
  const maxDepth = options?.maxDepth ?? 6;
  const maxFiles = options?.maxFiles ?? 600;
  const scanCeiling = Math.max(maxFiles * 10, 5000);
  const sinceMs = options?.sinceMs ?? null;
  const found: WalkedFile[] = [];

  function visit(dir: string, depth: number): void {
    if (depth > maxDepth || found.length >= scanCeiling) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= scanCeiling) break;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        visit(fullPath, depth + 1);
      } else if (entry.isFile() && predicate(fullPath, entry.name)) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size === 0) continue;
          if (sinceMs !== null && stat.mtimeMs <= sinceMs) continue;
          found.push({
            filePath: fullPath,
            mtimeMs: stat.mtimeMs,
            birthtimeMs: stat.birthtimeMs > 0 ? stat.birthtimeMs : stat.mtimeMs,
            size: stat.size,
          });
        } catch {
          // Ignore disappearing or unreadable files
        }
      }
    }
  }

  visit(rootDir, 0);
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return found.slice(0, maxFiles);
}

export function readJsonlRecords(filePath: string, maxBytes = 8 * 1024 * 1024): Record<string, unknown>[] {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0) return [];
    let raw: string;
    if (stat.size <= maxBytes) {
      raw = fs.readFileSync(filePath, "utf8");
    } else {
      // Read head + tail for huge transcripts so we preserve opening context and latest turns
      const fd = fs.openSync(filePath, "r");
      try {
        const half = Math.floor(maxBytes / 2);
        const headBuf = Buffer.alloc(half);
        const tailBuf = Buffer.alloc(half);
        fs.readSync(fd, headBuf, 0, half, 0);
        fs.readSync(fd, tailBuf, 0, half, stat.size - half);
        raw = `${headBuf.toString("utf8")}\n${tailBuf.toString("utf8")}`;
      } finally {
        fs.closeSync(fd);
      }
    }
    const records: Record<string, unknown>[] = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed[0] !== "{") continue;
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          records.push(parsed as Record<string, unknown>);
        }
      } catch {
        // Ignore truncated or partial lines
      }
    }
    return records;
  } catch {
    return [];
  }
}

export function readJsonObject(filePath: string): Record<string, unknown> | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Merges adjacent messages of the same role and applies optional secret redaction & length bounds.
 */
export function finalizeMessages(
  rawMessages: readonly WakeMessage[],
  options?: { includeToolNames?: boolean; redact?: boolean; maxMessages?: number }
): { messages: WakeMessage[]; redactedCount: number } {
  const includeTools = options?.includeToolNames ?? true;
  const doRedact = options?.redact ?? true;
  const maxMessages = options?.maxMessages ?? 120;
  let redactedCount = 0;

  const merged: WakeMessage[] = [];
  for (const msg of rawMessages) {
    let text = msg.text.trim();
    const tools = includeTools && msg.toolsUsed && msg.toolsUsed.length > 0
      ? Array.from(new Set(msg.toolsUsed))
      : undefined;
    if (!text && (!tools || tools.length === 0)) continue;

    if (doRedact && text) {
      const res = redactSecrets(text);
      text = res.text;
      redactedCount += res.count;
    }

    const prev = merged[merged.length - 1];
    if (prev && prev.role === msg.role) {
      const combinedText = [prev.text, text].filter(Boolean).join("\n\n");
      const combinedTools = includeTools
        ? Array.from(new Set([...(prev.toolsUsed ?? []), ...(tools ?? [])]))
        : [];
      merged[merged.length - 1] = {
        role: prev.role,
        text: combinedText,
        timestamp: msg.timestamp ?? prev.timestamp,
        ...(combinedTools.length > 0 ? { toolsUsed: combinedTools } : {}),
      };
    } else {
      merged.push({
        role: msg.role,
        text,
        ...(msg.timestamp ? { timestamp: msg.timestamp } : {}),
        ...(tools && tools.length > 0 ? { toolsUsed: tools } : {}),
      });
    }
  }

  const sliced = merged.length > maxMessages
    ? [...merged.slice(0, Math.floor(maxMessages * 0.4)), ...merged.slice(-Math.ceil(maxMessages * 0.6))]
    : merged;

  return { messages: sliced, redactedCount };
}

export function countUserTurns(messages: readonly WakeMessage[]): number {
  return messages.filter((m) => m.role === "user" && m.text.trim().length > 0).length;
}

export function matchesCwdFilter(sessionCwd: string | undefined, filterCwd: string | undefined): boolean {
  if (!filterCwd || filterCwd.trim().length === 0) return true;
  if (!sessionCwd) return false;
  const normSession = path.resolve(sessionCwd);
  const normFilter = path.resolve(filterCwd);
  return normSession === normFilter || normSession.startsWith(normFilter + path.sep);
}

/**
 * Generic parser for standard JSONL or JSON transcript files containing OpenAI/Anthropic/Gemini-style messages.
 */
export function parseGenericRecords(records: readonly Record<string, unknown>[]): {
  sessionId?: string;
  title?: string;
  cwd?: string;
  model?: string;
  startedAt?: unknown;
  updatedAt?: unknown;
  messages: WakeMessage[];
} {
  let sessionId: string | undefined;
  let title: string | undefined;
  let cwd: string | undefined;
  let model: string | undefined;
  let startedAt: unknown;
  let updatedAt: unknown;
  const messages: WakeMessage[] = [];

  for (const rec of records) {
    if (!sessionId) {
      const id = rec.sessionId ?? rec.session_id ?? rec.conversationId ?? rec.conversation_id;
      if (typeof id === "string" && id.trim()) sessionId = id.trim();
    }
    if (!title && typeof rec.title === "string" && rec.title.trim()) {
      title = rec.title.trim();
    }
    if (!cwd) {
      const c = rec.cwd ?? rec.workingDirectory ?? rec.projectPath ?? rec.workspace;
      if (typeof c === "string" && c.trim()) cwd = c.trim();
    }
    if (!model) {
      const m = rec.model ?? (rec.message as any)?.model;
      if (typeof m === "string" && m.trim()) model = m.trim();
    }
    const ts = rec.timestamp ?? rec.createdAt ?? rec.created_at ?? rec.time;
    if (ts !== undefined) {
      if (startedAt === undefined) startedAt = ts;
      updatedAt = ts;
    }

    // Nested messages array inside a single JSON session file
    if (Array.isArray(rec.messages)) {
      for (const item of rec.messages) {
        if (!item || typeof item !== "object") continue;
        const mObj = item as Record<string, unknown>;
        const role = normalizeRole(mObj.role ?? mObj.sender ?? mObj.author ?? mObj.type);
        if (!role) continue;
        const { text, toolsUsed } = extractTextAndTools(mObj.content ?? mObj.parts ?? mObj.text);
        if (!text && toolsUsed.length === 0) continue;
        messages.push({
          role,
          text,
          ...(typeof mObj.timestamp === "string" ? { timestamp: mObj.timestamp } : {}),
          ...(toolsUsed.length > 0 ? { toolsUsed } : {}),
        });
      }
      continue;
    }

    const msgObj = (rec.message && typeof rec.message === "object" ? (rec.message as Record<string, unknown>) : rec);
    const role = normalizeRole(msgObj.role ?? rec.role ?? rec.type ?? rec.sender);
    if (!role) continue;
    const { text, toolsUsed } = extractTextAndTools(msgObj.content ?? msgObj.parts ?? msgObj.text ?? rec.content ?? rec.text);
    if (!text && toolsUsed.length === 0) continue;
    messages.push({
      role,
      text,
      ...(typeof ts === "string" ? { timestamp: ts } : {}),
      ...(toolsUsed.length > 0 ? { toolsUsed } : {}),
    });
  }

  return { sessionId, title, cwd, model, startedAt, updatedAt, messages };
}

export function normalizeRole(raw: unknown): "user" | "assistant" | null {
  if (typeof raw !== "string") return null;
  const lower = raw.toLowerCase();
  if (lower === "user" || lower === "human" || lower === "user_message") return "user";
  if (lower === "assistant" || lower === "model" || lower === "agent" || lower === "agent_message") return "assistant";
  return null;
}
