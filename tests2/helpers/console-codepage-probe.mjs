// Probe for tests2/bin-codepage.test.ts — runs under plain `node` (no tsx) so it
// behaves exactly like the real launcher's child.
//
// 1. put the console on the legacy 936 (GBK) code page,
// 2. report what a CHILD process sees (`chcp` reads the console code page),
// 3. apply the launcher's switch,
// 4. report again.
//
// On a localized Windows the `chcp` reply itself is Chinese: at 936 those bytes
// are GBK (mojibake when decoded as UTF-8), after 65001 they are UTF-8. That is
// the readability evidence; on an English install the reply is ASCII, so the
// test only checks the code-page number there.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setConsoleUtf8 } from "../../bin/launch.js";

// ── cmd.exe wrapper ─────────────────────────────────────────────────────────
//
// On Windows a `.cmd` wrapper is the only way to run something under a legacy
// code page without inventing a console of our own: cmd.exe parses the script
// according to the console's CURRENT code page, and a `chcp 936` inside the
// file turns that into "the rest of this file is GBK".
//
// That makes any non-ASCII absolute path fatal: a Windows user name such as
// `C:\Users\<中文>\…` written as UTF-8 bytes is re-read as GBK garbage after the
// chcp call and cmd.exe reports 系统找不到指定的路径 /
// "The system cannot find the path specified." (issue #9). Two rules keep the
// parse independent of the code page:
//   1. every path written into the script is RELATIVE to the child cwd — the
//      directory names inside the temp root are ours and stay ASCII;
//   2. the script is ASCII only, and the code-page switch happens on the first
//      line, before anything else could be re-read.
//
// `cd /d` is omitted on purpose: `spawn(cmd, ["/d","/c",wrapper], {cwd})` already
// puts the child in `cwd`, and a drive-letter switch is one more path cmd.exe
// could mangle.
export function writeCodePageWrapper(dir, lines) {
  const wrapper = join(dir, "run.cmd");
  writeFileSync(wrapper, ["@echo off", ...lines].join("\r\n") + "\r\n", "utf-8");
  return wrapper;
}

const chcp = join(process.env.SystemRoot ?? "C:\Windows", "System32", "chcp.com");
// No windowsHide: chcp must share THIS tree's console, otherwise it changes the
// code page of a private hidden console and nothing observable moves.
const childSees = () =>
  execFileSync(chcp, [], { stdio: ["ignore", "pipe", "ignore"] }).toString("utf8");

execFileSync(chcp, ["936"], { stdio: "ignore" });
const before = childSees();

const result = setConsoleUtf8();
const after = childSees();

process.stdout.write(JSON.stringify({ before, after, applied: result.applied, ok: result.ok }));
