// Pure launch specification for the `orbloop` bin shim.
// Keeping this separate makes argument pass-through testable without spawning.
//
// Both paths are ABSOLUTE (resolved from the package root) on purpose: the shim
// spawns the child with cwd = the user's current directory, so a relative
// `src/repl.ts` would be looked up in the user's project instead of the package.
// Absolute paths also make the same spec work for `npm link` (package root ==
// repo root) and for a global install.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { buildChildEnv } from "./path-env.js";

const requireFromPackage = createRequire(import.meta.url);

/**
 * tsx CLI used to run the TypeScript entry points; avoid npx/cmd.exe argument mangling.
 *
 * tsx is a regular dependency, and npm hoists it to the installer's
 * `node_modules` — an installed package has no `node_modules/orbloop/node_modules/tsx`,
 * so resolve it the way Node resolves imports. The nested path stays as the fallback
 * for a node_modules-less checkout.
 */
export function tsxCliPath(projectRoot) {
  try {
    return join(dirname(requireFromPackage.resolve("tsx/package.json")), "dist", "cli.mjs");
  } catch {
    return join(projectRoot, "node_modules", "tsx", "dist", "cli.mjs");
  }
}

/** Agent entry point inside the package (absolute, independent of the child cwd). */
export function replEntryPath(projectRoot) {
  return join(projectRoot, "src", "repl.ts");
}

/** Desktop engine entry point inside the package (absolute, same rule as above). */
export function engineEntryPath(projectRoot) {
  return join(projectRoot, "src", "engine.ts");
}

export function buildTsxLaunch(input) {
  return {
    command: input.execPath ?? process.execPath,
    args: [tsxCliPath(input.projectRoot), replEntryPath(input.projectRoot), ...(input.args ?? [])],
  };
}

/**
 * Spawn options for the agent child — shared by the bin shim and the desktop
 * EngineBridge (desktop/bridge.mjs), which only overrides `stdio` and adds
 * windowsHide because it speaks JSONL over pipes.
 *
 * `cwd` is deliberately the CALLER's directory and must never be the package
 * root: the agent derives its workspace from process.cwd()
 * (getWorkspaceRoot() in src/security/paths.ts), so chdir-ing into the package
 * would make a globally installed `orbloop` read and write inside
 * node_modules/orbloop. The entry path above is absolute, so nothing needs the
 * package root as cwd.
 *
 * PATH still comes from buildChildEnv with the package root, which keeps the
 * package's own `node_modules/.bin` (tsx) resolvable regardless of the caller's
 * directory; the PATH building rules themselves are unchanged.
 */
export function buildSpawnOptions(input) {
  return {
    cwd: process.cwd(),
    stdio: input.stdio ?? "inherit",
    env: buildChildEnv(input.baseEnv, { cwd: input.projectRoot }),
    shell: false,
  };
}

/**
 * Windows: switch the CONSOLE's output code page to UTF-8 (65001) before the
 * agent child starts, so Chinese prompts and any `cmd.exe` output it relays are
 * not mojibake on a 936 (GBK) / 437 console.
 *
 * The code page belongs to the console, not to a process: `chcp.com` changes it
 * for the whole window, which is exactly what the child needs and what the
 * built-in shell tool already assumes per command. It must therefore share the
 * caller's console — `windowsHide` (CREATE_NO_WINDOW) would give chcp.com a
 * console of its own and silently change nothing. Best effort by design: a
 * missing/redirected console must never stop the launch, so the result is
 * informational and callers ignore failures.
 *
 * Non-Windows is a strict no-op: no extra process, no env change, no output.
 */
export function setConsoleUtf8(input = {}) {
  const platform = input.platform ?? process.platform;
  if (platform !== "win32") return { applied: false, reason: "not-windows" };
  if (input.enabled === false) return { applied: false, reason: "disabled" };
  const exec = input.exec ?? spawnSync;
  const systemRoot = input.systemRoot ?? process.env.SystemRoot ?? process.env.WINDIR ?? "C:\\Windows";
  const chcp = input.chcpPath ?? join(systemRoot, "System32", "chcp.com");
  try {
    const r = exec(chcp, ["65001"], { stdio: "ignore", shell: false });
    return { applied: true, ok: r?.status === 0 };
  } catch (error) {
    return { applied: false, reason: "exec-failed", error };
  }
}
