import * as path from "node:path";
import { resolveEnv, resolveHome } from "../normalize.js";
import { createLocalStoreAdapter } from "./shared.js";

export const codebuddyWakeAdapter = createLocalStoreAdapter({
  id: "codebuddy",
  displayName: "CodeBuddy Code",
  resolveDirs: (options) => {
    const root = resolveEnv("CODEBUDDY_CONFIG_DIR", options) ?? path.join(resolveHome(options), ".codebuddy");
    return [path.join(root, "projects"), path.join(root, "sessions")];
  },
});
