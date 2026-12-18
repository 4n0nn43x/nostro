// What the CLI scripts share: the repository root and the keys in .env.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Load KEY=value lines from .env into process.env, without overriding what is already set. */
export function loadEnv() {
  const file = join(ROOT, ".env");
  for (const line of existsSync(file) ? readFileSync(file, "utf8").split("\n") : []) {
    const m = line.match(/^([A-Z_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
