import * as path from "node:path";
import { resolveEnv, resolveHome } from "../normalize.js";
import { createLocalStoreAdapter } from "./shared.js";

export const qoderWakeAdapter = createLocalStoreAdapter({
  id: "qoder",
  displayName: "Qoder",
  resolveDirs: (options) => {
    const root = resolveEnv("QODER_HOME", options) ?? path.join(resolveHome(options), ".qoder");
    return [path.join(root, "projects"), path.join(root, "sessions")];
  },
});
