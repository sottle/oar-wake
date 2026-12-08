import type { WakeAdapter } from "../types.js";

const UNSUPPORTED_REASON = "Devin stores session history remotely; no local plaintext transcript directory is exposed.";

export const devinWakeAdapter: WakeAdapter = {
  id: "devin",
  displayName: "Devin",
  capabilities: {
    tier: "tier3",
    strategy: "unsupported",
    list: false,
    read: false,
    incrementalMtime: false,
    resumeCommand: false,
    notes: UNSUPPORTED_REASON,
  },
  hasLocalStore() {
    return false;
  },
  async list() {
    return {
      kind: "unsupported",
      code: "native_history_unavailable",
      reason: UNSUPPORTED_REASON,
    };
  },
  async read() {
    return {
      kind: "unsupported",
      code: "native_history_unavailable",
      reason: UNSUPPORTED_REASON,
    };
  },
};
