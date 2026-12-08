import * as path from "node:path";
import { resolveEnv, resolveHome } from "../normalize.js";
import { createLocalStoreAdapter } from "./shared.js";

export const dshWakeAdapter = createLocalStoreAdapter({
  id: "dsh",
  displayName: "DeepSeek Harness",
  resolveDirs: (options) => {
    const root = resolveEnv("DSH_HOME", options) ?? path.join(resolveHome(options), ".dsh");
    return [path.join(root, "sessions")];
  },
});
