// =============================================================================
// Startup guidance — the three things a non-technical first-run user needs to
// see, in plain language, in the first seconds of the REPL:
//
//   1. `workspace = <abs path>`  — the invisible convention made visible.
//   2. a warning when that path is a dangerous workspace (disk root, C:\Windows,
//      Program Files, the home directory itself, anywhere inside node_modules),
//      WITHOUT blocking startup: the way out is `cd` + `orbloop`.
//   3. a reminder that stdin is not a real terminal (input will not echo), and
//      a first-run example set for a project directory that has no files yet.
//
// Rules these strings follow (enforced by tests2/startup-guidance.test.ts):
//   * phenomenon → cause → one copy-pasteable next step, always in that order;
//   * ≤ 80 terminal columns per line (CJK counts as 2), no emoji pile-up;
//   * one wording per condition (the danger hint asks checkWorkspaceChoice()
//     which rule fired instead of re-deriving it here);
//   * never printed in engine mode (stdout there is the JSONL protocol).
// =============================================================================

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { canonicalPath, checkWorkspaceChoice, isInsideNodeModules } from "../../bin/workspace-choice.js";
import { sessionBelongsToWorkspace } from "../session/workspace-scope.js";

/** `workspace = <absolute path>` — one line, printed by every non-engine start. */
export function workspaceLine(dir: string): string {
  return `workspace = ${canonicalPath(dir)}`;
}

/** The workspace the way a user can retype it: `cd D:\项目` / `cd ~/项目`. */
export function workspaceCdExample(platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? "cd D:\\我的项目" : "cd ~/我的项目";
}

const DANGER_PHENOMENON: Record<string, string> = {
  "filesystem-root": "workspace 是整块磁盘的根目录，不是项目目录",
  "home-directory": "workspace 是你的用户目录（家目录），不是项目目录",
  "system-directory": "workspace 是系统目录，不是项目目录",
  "windows-directory": "workspace 在 C:\\Windows 里，这是系统目录",
  "node-modules": "workspace 在 node_modules 里，那是第三方依赖目录",
};

const DANGER_CAUSE: Record<string, string> = {
  "filesystem-root": "工作区就是启动目录，agent 会扫描并改动整盘文件",
  "home-directory": "工作区就是启动目录，整个用户目录都会被当成一个项目",
  "system-directory": "工作区就是启动目录，这里全是系统文件，改错会坏系统",
  "windows-directory": "工作区就是启动目录，这里全是系统文件，改错会坏系统",
  "node-modules": "工作区就是启动目录，装依赖时这个目录会被删掉重写",
};

/**
 * Warning lines for a dangerous workspace; empty when the directory is fine.
 * Never blocks: the last line is the command that moves the user elsewhere.
 *
 * The dangerous/not-dangerous judgement is `checkWorkspaceChoice()` — the same
 * rule set the desktop switch and `workspace_check` use — plus the
 * node_modules rule, which only warns here and never refuses.
 */
export function workspaceDangerHint(dir: string, platform: NodeJS.Platform = process.platform): string[] {
  const abs = canonicalPath(dir);
  const choice = checkWorkspaceChoice(abs);
  const code = choice.ok ? (isInsideNodeModules(abs) ? "node-modules" : "") : choice.code;
  const phenomenon = DANGER_PHENOMENON[code];
  const cause = DANGER_CAUSE[code];
  if (!phenomenon || !cause) return [];
  return [
    `  ⚠ 现象：${phenomenon}`,
    `  · 原因：${cause}`,
    "  · 下一步：先退出，cd 到你的项目目录，再运行 orbloop",
    `  → ${workspaceCdExample(platform)}`,
    "  → orbloop",
  ];
}

/**
 * stdin is a pipe / IDE output panel, not a terminal: typed input never appears
 * and Enter is never delivered, so the REPL looks frozen. Naming the fix is the
 * whole point — no question, no "continue?".
 */
export function nonInteractiveTerminalNotice(): string[] {
  return [
    "  ⚠ 现象：这里的输入框不会显示你打的字，回车也送不出去",
    "  · 原因：标准输入不是真终端（IDE 输出面板、任务输出、管道都这样）",
    "  · 下一步：换一个 PowerShell 窗口，重新运行",
    "  → orbloop",
  ];
}

/** First-run examples for a project directory that contains no files yet. */
export function emptyProjectHint(): string[] {
  return [
    "  · 这个目录还没有项目文件，可以直接照着问：",
    '    "帮我用 Node.js 写一个 hello world，并运行它"',
    '    "初始化一个 git 仓库，加一个 README 文件"',
    '    "做一个记账网页，双击就能打开"',
  ];
}

/**
 * True when `workspace` has never run a session before — i.e. this boot is the
 * first session in this directory. Derived from the existing session records
 * (`~/.orbloop/sessions/<id>/meta.json`, scoped by workDir) so no new state file
 * is introduced; the current session is excluded because initSession() already
 * created it.
 */
export function isFirstWorkspaceSession(
  sessionsDir: string,
  workspace: string,
  currentSessionId: string,
): boolean {
  let ids: string[];
  try {
    ids = readdirSync(sessionsDir);
  } catch {
    return true; // no sessions directory yet → definitely the first one
  }
  for (const id of ids) {
    if (id === currentSessionId) continue;
    if (sessionBelongsToWorkspace(join(sessionsDir, id), workspace)) return false;
  }
  return true;
}
