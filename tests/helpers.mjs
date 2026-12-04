import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SKILL = fileURLToPath(new URL("../skills/animated-flow-gif/", import.meta.url));

/** Runs one of the skill's scripts and resolves with { status, stdout, stderr }. */
export function run(script, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(SKILL, "scripts", script), ...args], {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}
