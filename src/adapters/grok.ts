import * as path from "node:path";
import { resolveEnv, resolveHome } from "../normalize.js";
import { createLocalOrUnsupportedAdapter } from "./shared.js";

export const grokWakeAdapter = createLocalOrUnsupportedAdapter({
  id: "grok",
  displayName: "Grok Build",
  resolveDirs: (options) => {
    const root = resolveEnv("GROK_HOME", options) ?? path.join(resolveHome(options), ".grok");
    return [path.join(root, "sessions")];
  },
  unsupportedReason: "Grok Build does not expose a stable local plaintext session transcript directory on this machine.",
});
