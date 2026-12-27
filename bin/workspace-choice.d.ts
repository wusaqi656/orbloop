export declare function canonicalPath(p: string): string;
export declare function normalizeCanonicalPath(p: string): string;
export declare function sameWorkspacePath(a: unknown, b: unknown): boolean;
export declare function isSystemWriteBlockedNormalized(target: string): string | null;
export type WorkspaceRefusalCode =
  | "empty"
  | "missing"
  | "not-directory"
  | "unreadable"
  | "filesystem-root"
  | "home-directory"
  | "system-directory"
  | "windows-directory";
export declare function checkWorkspaceChoice(
  dir: string,
): { ok: true; root: string } | { ok: false; code: WorkspaceRefusalCode; error: string };
export declare function isInsideNodeModules(dir: string): boolean;
