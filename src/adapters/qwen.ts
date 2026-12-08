import * as path from "node:path";
import { resolveHome } from "../normalize.js";
import { createLocalStoreAdapter } from "./shared.js";

export const qwenWakeAdapter = createLocalStoreAdapter({
  id: "qwen",
  displayName: "Qwen Code",
  resolveDirs: (options) => {
    const home = resolveHome(options);
    return [
      path.join(home, ".qwen", "projects"),
      path.join(home, ".qwen", "sessions"),
      path.join(home, ".qwen", "tmp"),
    ];
  },
  formatResumeCommand: (id) => `qwen --resume ${id}`,
});
