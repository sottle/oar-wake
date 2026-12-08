export type KnownWakeRuntimeId =
  | "antigravity"
  | "claude"
  | "codebuddy"
  | "codex"
  | "cursor"
  | "devin"
  | "dsh"
  | "factory"
  | "grok"
  | "kimi"
  | "opencode"
  | "pi"
  | "qoder"
  | "qwen";

export type WakeSupportTier = "tier1" | "tier2" | "tier3";

export type WakeReadStrategy = "filesystem" | "cli-export" | "unsupported";

export interface WakeCapabilities {
  readonly tier: WakeSupportTier;
  readonly strategy: WakeReadStrategy;
  readonly list: boolean;
  readonly read: boolean;
  readonly incrementalMtime: boolean;
  readonly resumeCommand: boolean;
  readonly notes?: string;
}

export interface WakeSummary {
  readonly id: string;
  readonly runtimeId: string;
  readonly runtimeName: string;
  readonly title: string;
  readonly cwd?: string;
  readonly model?: string;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly turnCount: number;
  readonly filePath?: string;
  readonly resumeCommand?: string;
}

export interface WakeMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly timestamp?: string;
  readonly toolsUsed?: readonly string[];
}

export interface WakeTranscript extends WakeSummary {
  readonly messages: readonly WakeMessage[];
  readonly redactedCount: number;
}

export interface ListWakesOptions {
  /** Only return sessions whose updatedAt is strictly newer than this timestamp. */
  readonly since?: Date | string;
  /** Filter sessions whose recorded working directory matches or starts with this path. */
  readonly cwd?: string;
  /** Maximum sessions returned per runtime (default: 50). */
  readonly limit?: number;
  /** Minimum conversational turns (user messages) required (default: 1). */
  readonly minTurns?: number;
  /** Exclude automated/headless JSON batch prompts (default: true). */
  readonly excludeAutomated?: boolean;
  /** Optional environment override for testing or shell-captured env. */
  readonly env?: NodeJS.ProcessEnv;
  /** Optional home directory override for testing. */
  readonly homeDir?: string;
}

export interface ReadWakeOptions {
  /** Include compact tool-name annotations on assistant messages (default: true). */
  readonly includeToolNames?: boolean;
  /** Redact common API keys, tokens, and private keys (default: true). */
  readonly redactSecrets?: boolean;
  /** Maximum normalized messages to return (default: 120). */
  readonly maxMessages?: number;
  /** Optional environment override. */
  readonly env?: NodeJS.ProcessEnv;
  /** Optional home directory override. */
  readonly homeDir?: string;
}

export type WakeResult<T> =
  | {
      readonly kind: "ok";
      readonly value: T;
      readonly partial: boolean;
    }
  | {
      readonly kind: "not_found";
      readonly reason: string;
    }
  | {
      readonly kind: "unsupported";
      readonly code: "native_history_unavailable" | "not_installed";
      readonly reason: string;
    };

export interface WakeAdapter {
  readonly id: KnownWakeRuntimeId | (string & {});
  readonly displayName: string;
  readonly capabilities: WakeCapabilities;
  /** Returns whether this runtime's local session store exists on disk right now. */
  hasLocalStore(options?: Pick<ListWakesOptions, "env" | "homeDir">): boolean;
  list(options?: ListWakesOptions): Promise<WakeResult<WakeSummary[]>>;
  read(sessionId: string, options?: ReadWakeOptions): Promise<WakeResult<WakeTranscript>>;
}

export interface WakeRuntimeDescriptor {
  readonly id: string;
  readonly displayName: string;
  readonly capabilities: WakeCapabilities;
  readonly hasLocalStore: boolean;
}
