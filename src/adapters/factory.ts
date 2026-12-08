import * as path from "node:path";
import { resolveHome } from "../normalize.js";
import { createLocalStoreAdapter } from "./shared.js";

export const factoryWakeAdapter = createLocalStoreAdapter({
  id: "factory",
  displayName: "Factory Droid",
  resolveDirs: (options) => [path.join(resolveHome(options), ".factory", "sessions")],
  formatResumeCommand: (id) => `droid --resume ${id}`,
});
