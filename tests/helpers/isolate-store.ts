import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// A default-path regression must never discover the operator's real store.
const root = mkdtempSync(join(tmpdir(), "los-test-user-"));
const previousDataDir = process.env.LEARNING_OS_DATA_DIR;
const previousXdg = process.env.XDG_DATA_HOME;
process.env.LEARNING_OS_DATA_DIR = join(root, "store");
process.env.XDG_DATA_HOME = join(root, "share");
afterAll(() => {
  if (previousDataDir === undefined) delete process.env.LEARNING_OS_DATA_DIR;
  else process.env.LEARNING_OS_DATA_DIR = previousDataDir;
  if (previousXdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = previousXdg;
  rmSync(root, { recursive: true, force: true });
});
