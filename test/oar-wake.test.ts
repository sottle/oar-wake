import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  defaultWakes,
  isAutomatedSession,
  listWakes,
  readWake,
  redactSecrets,
} from "../src/index.js";

function makeTempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "oar-wake-test-"));
}

function writeFileRecursive(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

describe("oar-wake standalone package", () => {
  test("registers all 14 @botiverse/oar runtimes", () => {
    const ids = defaultWakes.list().map((a) => a.id).sort();
    expect(ids).toEqual([
      "antigravity",
      "claude",
      "codebuddy",
      "codex",
      "cursor",
      "devin",
      "dsh",
      "factory",
      "grok",
      "kimi",
      "opencode",
      "pi",
      "qoder",
      "qwen",
    ]);
  });

  test("redacts common secrets and detects automated Sottle loops", () => {
    const sample =
      "Use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz1234 and ghp_1234567890abcdefghij123456 with Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload";
    const res = redactSecrets(sample);
    expect(res.count).toBe(3);
    expect(res.text).not.toContain("sk-ant-");
    expect(res.text).not.toContain("ghp_");
    expect(res.text).toContain("Bearer [REDACTED]");

    expect(
      isAutomatedSession("Analyze the following saved item and respond with STRICT JSON ONLY: {...}", "/tmp/foo", 1)
    ).toBe(true);
    expect(
      isAutomatedSession("Review this architecture", "/tmp/sottle-deepdive-12345", 2)
    ).toBe(true);
    expect(
      isAutomatedSession("How should we design SQLite WAL concurrency for our Swift app?", "/Users/dev/sottle", 4)
    ).toBe(false);
  });

  test("Claude Code JSONL list, read, automated exclusion, and redaction", async () => {
    const home = makeTempHome();
    try {
      const realSession = path.join(home, ".claude", "projects", "-Users-dev-sottle", "sess-claude-1.jsonl");
      writeFileRecursive(
        realSession,
        [
          JSON.stringify({
            type: "user",
            sessionId: "sess-claude-1",
            cwd: "/Users/dev/sottle",
            timestamp: "2026-11-29T10:00:00.000Z",
            message: { role: "user", content: "How should we structure SQLite WAL pooling in GRDB?" },
          }),
          JSON.stringify({
            type: "assistant",
            sessionId: "sess-claude-1",
            cwd: "/Users/dev/sottle",
            timestamp: "2026-11-29T10:00:05.000Z",
            message: {
              role: "assistant",
              model: "claude-sonnet-4-5",
              content: [
                { type: "thinking", thinking: "internal chain of thought" },
                { type: "tool_use", name: "Read", id: "t1", input: {} },
                { type: "text", text: "Use DatabasePool with WAL mode and avoid passing sk-ant-secretkey123456789012345 in logs." },
              ],
            },
          }),
          JSON.stringify({
            type: "user",
            sessionId: "sess-claude-1",
            cwd: "/Users/dev/sottle",
            timestamp: "2026-11-29T10:01:00.000Z",
            message: { role: "user", content: "What about FTS5 trusted_schema on macOS?" },
          }),
          JSON.stringify({
            type: "assistant",
            sessionId: "sess-claude-1",
            cwd: "/Users/dev/sottle",
            timestamp: "2026-11-29T10:01:04.000Z",
            message: { role: "assistant", content: "Enable PRAGMA trusted_schema = ON inside prepareDatabase." },
          }),
        ].join("\n")
      );

      // Automated one-shot Sottle session should be excluded by default
      const automatedSession = path.join(home, ".claude", "projects", "-Users-dev-sottle", "sess-auto.jsonl");
      writeFileRecursive(
        automatedSession,
        [
          JSON.stringify({
            type: "user",
            sessionId: "sess-auto",
            cwd: "/Users/dev/sottle",
            timestamp: "2026-11-29T11:00:00.000Z",
            message: { role: "user", content: "Respond with STRICT JSON ONLY for these 10 repos." },
          }),
          JSON.stringify({
            type: "assistant",
            sessionId: "sess-auto",
            timestamp: "2026-11-29T11:00:02.000Z",
            message: { role: "assistant", content: "[]" },
          }),
        ].join("\n")
      );

      // Subagent file should be skipped
      writeFileRecursive(
        path.join(home, ".claude", "projects", "-Users-dev-sottle", "agent-sub1.jsonl"),
        JSON.stringify({ type: "user", message: { role: "user", content: "subagent work" } })
      );

      const listed = await listWakes("claude", { homeDir: home, minTurns: 2 });
      expect(listed.kind).toBe("ok");
      if (listed.kind === "ok") {
        expect(listed.value.length).toBe(1);
        expect(listed.value[0].id).toBe("sess-claude-1");
        expect(listed.value[0].turnCount).toBe(2);
        expect(listed.value[0].model).toBe("claude-sonnet-4-5");
        expect(listed.value[0].resumeCommand).toBe("claude --resume sess-claude-1");
      }

      const full = await readWake("claude", "sess-claude-1", { homeDir: home });
      expect(full.kind).toBe("ok");
      if (full.kind === "ok") {
        expect(full.value.messages.length).toBe(4);
        expect(full.value.redactedCount).toBe(1);
        expect(full.value.messages[1].text).toContain("[REDACTED]");
        expect(full.value.messages[1].text).not.toContain("internal chain");
        expect(full.value.messages[1].toolsUsed).toEqual(["Read"]);
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test("Codex, Pi, Antigravity, Kimi, and OpenCode fixtures parse cleanly", async () => {
    const home = makeTempHome();
    try {
      // 1. Codex
      writeFileRecursive(
        path.join(home, ".codex", "sessions", "2026", "11", "30", "rollout-codex-1.jsonl"),
        [
          JSON.stringify({
            timestamp: "2026-11-30T08:00:00Z",
            type: "session_meta",
            payload: { id: "codex-abc", cwd: "/Users/dev/app", timestamp: "2026-11-30T08:00:00Z" },
          }),
          JSON.stringify({
            timestamp: "2026-11-30T08:00:01Z",
            type: "turn_context",
            payload: { model: "o4-mini", cwd: "/Users/dev/app" },
          }),
          JSON.stringify({
            timestamp: "2026-11-30T08:00:02Z",
            type: "response_item",
            payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Optimize Accelerate vDSP dot product" }] },
          }),
          JSON.stringify({
            timestamp: "2026-11-30T08:00:05Z",
            type: "response_item",
            payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Use vDSP_mmul on a contiguous Float matrix." }] },
          }),
        ].join("\n")
      );

      // 2. Pi
      writeFileRecursive(
        path.join(home, ".pi", "agent", "sessions", "proj-a", "pi-sess-1.jsonl"),
        [
          JSON.stringify({ type: "session", id: "pi-1", cwd: "/Users/dev/pi-app", timestamp: "2026-11-30T09:00:00Z" }),
          JSON.stringify({ type: "model_change", modelId: "claude-sonnet-4", timestamp: "2026-11-30T09:00:01Z" }),
          JSON.stringify({ type: "message", timestamp: "2026-11-30T09:00:02Z", message: { role: "user", content: "Design a minimal command palette" } }),
          JSON.stringify({ type: "message", timestamp: "2026-11-30T09:00:06Z", message: { role: "assistant", content: "Keep instant local recall under 15ms." } }),
        ].join("\n")
      );

      // 3. Antigravity (real native USER_INPUT / PLANNER_RESPONSE / GENERIC / SYSTEM_MESSAGE schema)
      writeFileRecursive(
        path.join(home, ".gemini", "antigravity-cli", "brain", "conv-agy-1", ".system_generated", "logs", "transcript.jsonl"),
        [
          JSON.stringify({
            step_index: 0,
            source: "USER_EXPLICIT",
            type: "USER_INPUT",
            created_at: "2026-11-30T09:30:00Z",
            content: "<USER_REQUEST>\nBuild oar-wake for Sottle\n</USER_REQUEST>\n<USER_SETTINGS_CHANGE>Model changed</USER_SETTINGS_CHANGE>",
          }),
          JSON.stringify({
            step_index: 1,
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            created_at: "2026-11-30T09:30:02Z",
            model: "gemini-4-neon-high",
            thinking: "internal reasoning",
            tool_calls: [{ name: "read_file", args: {} }],
          }),
          JSON.stringify({
            step_index: 2,
            source: "MODEL",
            type: "GENERIC",
            created_at: "2026-11-30T09:30:03Z",
            content: "raw tool stdout should be ignored",
          }),
          JSON.stringify({
            step_index: 3,
            source: "SYSTEM",
            type: "SYSTEM_MESSAGE",
            created_at: "2026-11-30T09:30:04Z",
            content: "internal system reminder",
          }),
          JSON.stringify({
            step_index: 4,
            source: "MODEL",
            type: "PLANNER_RESPONSE",
            created_at: "2026-11-30T09:30:08Z",
            model: "gemini-4-neon-high",
            content: "Let's design a standalone WakeRegistry covering all 14 OAR runtimes.",
          }),
        ].join("\n")
      );

      // 4. Kimi Code
      writeFileRecursive(
        path.join(home, ".kimi", "kimi.json"),
        JSON.stringify({ work_dirs: [{ path: "/Users/dev/kimi-proj", hash: "ws123" }] })
      );
      writeFileRecursive(
        path.join(home, ".kimi", "sessions", "ws123", "kimi-sess-1", "context.jsonl"),
        [
          JSON.stringify({ role: "user", content: "Explain Model2Vec Safetensors loading in Swift", timestamp: "2026-11-30T10:00:00Z" }),
          JSON.stringify({ role: "assistant", content: "Read the 8-byte little-endian header length first.", timestamp: "2026-11-30T10:00:05Z" }),
        ].join("\n")
      );

      // 5. OpenCode storage tree
      const ocRoot = path.join(home, ".local", "share", "opencode", "storage");
      writeFileRecursive(
        path.join(ocRoot, "session", "proj1", "ses_oc1.json"),
        JSON.stringify({ id: "ses_oc1", title: "SwiftUI Window Chrome Fix", directory: "/Users/dev/sottle", time: { created: 1764490000000, updated: 1764490500000 } })
      );
      writeFileRecursive(
        path.join(ocRoot, "message", "ses_oc1", "msg_1.json"),
        JSON.stringify({ id: "msg_1", role: "user", time: { created: 1764490000000 } })
      );
      writeFileRecursive(
        path.join(ocRoot, "part", "msg_1", "prt_1.json"),
        JSON.stringify({ id: "prt_1", type: "text", text: "Traffic lights flicker on window resize" })
      );
      writeFileRecursive(
        path.join(ocRoot, "message", "ses_oc1", "msg_2.json"),
        JSON.stringify({ id: "msg_2", role: "assistant", modelID: "gpt-5", time: { created: 1764490100000 } })
      );
      writeFileRecursive(
        path.join(ocRoot, "part", "msg_2", "prt_2.json"),
        JSON.stringify({ id: "prt_2", type: "text", text: "Observe frameDidChangeNotification synchronously with CATransaction.setDisableActions(true)." })
      );

      const all = await listWakes(["codex", "pi", "antigravity", "kimi", "opencode"], { homeDir: home, minTurns: 1 });
      expect(all.kind).toBe("ok");
      if (all.kind === "ok") {
        const ids = all.value.map((s) => `${s.runtimeId}:${s.id}`).sort();
        expect(ids).toEqual([
          "antigravity:conv-agy-1",
          "codex:codex-abc",
          "kimi:kimi-sess-1",
          "opencode:ses_oc1",
          "pi:pi-1",
        ]);
        const kimi = all.value.find((s) => s.runtimeId === "kimi");
        expect(kimi?.cwd).toBe("/Users/dev/kimi-proj");
        const oc = all.value.find((s) => s.runtimeId === "opencode");
        expect(oc?.title).toBe("SwiftUI Window Chrome Fix");
        expect(oc?.model).toBe("gpt-5");
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test("Generic local store adapters & unsupported runtime contract", async () => {
    const home = makeTempHome();
    try {
      // Local store adapter: Factory Droid
      writeFileRecursive(
        path.join(home, ".factory", "sessions", "droid-1.json"),
        JSON.stringify({
          sessionId: "droid-1",
          cwd: "/Users/dev/infra",
          messages: [
            { role: "user", content: "Audit our GitHub Actions cache keys" },
            { role: "assistant", content: "Key off Cargo.lock hash and target triple." },
          ],
        })
      );

      const droid = await listWakes("factory", { homeDir: home });
      expect(droid.kind).toBe("ok");
      if (droid.kind === "ok") {
        expect(droid.value.length).toBe(1);
        expect(droid.value[0].resumeCommand).toBe("droid --resume droid-1");
      }

      // Remote-only runtime: Devin honestly reports unsupported
      const devin = await listWakes("devin", { homeDir: home });
      expect(devin.kind).toBe("unsupported");
      if (devin.kind === "unsupported") {
        expect(devin.code).toBe("native_history_unavailable");
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});
