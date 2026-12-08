import * as path from "node:path";
import { resolveHome } from "../normalize.js";
import { createLocalOrUnsupportedAdapter } from "./shared.js";

export const cursorWakeAdapter = createLocalOrUnsupportedAdapter({
  id: "cursor",
  displayName: "Cursor Agent",
  resolveDirs: (options) => [path.join(resolveHome(options), ".cursor", "agent-transcripts")],
  unsupportedReason:
    "Cursor Agent stores transcripts in opaque SDK / cloud state without a stable local plaintext transcript directory.",
});
