/**
 * Python's pathlib for the one place a path is shown to the model: the
 * decisions log. `Path(x).expanduser()` and `str(Path(x))` differ from
 * Node's path module (`~user`, '.', '//' handling), and the tool prints the
 * path back, so the text must match.
 */
import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";

/**
 * str(PurePosixPath(p)): drops empty and '.' segments and a trailing slash,
 * keeps '..', and keeps a leading '//' (but not '///') as POSIX allows.
 * Windows paths are left to path.win32.normalize, a close approximation.
 */
export function pyPathStr(p: string, platform: string = process.platform): string {
  if (platform === "win32") return path.win32.normalize(p);
  const root = p.startsWith("//") && !p.startsWith("///") ? "//" : p.startsWith("/") ? "/" : "";
  const parts = p.split("/").filter((part) => part !== "" && part !== ".");
  return root + parts.join("/") || ".";
}

/** Home folder of a named user, from the passwd file; null if unknown. */
function userHome(name: string): string | null {
  try {
    const me = userInfo();
    if (me.username === name) return me.homedir;
  } catch {
    // no passwd entry for this process: fall through to the file
  }
  try {
    for (const line of readFileSync("/etc/passwd", "utf-8").split("\n")) {
      const fields = line.split(":");
      if (fields[0] === name && fields.length >= 6) return fields[5];
    }
  } catch {
    // no passwd file (Windows): unknown user
  }
  return null;
}

/**
 * Path(p).expanduser() as Python 3.11 does it: only a first segment of '~'
 * or '~name' is expanded, and an unknown user raises the same error text
 * ("Could not determine home directory."). Returns the normalised str().
 */
export function pyExpandUser(p: string): string {
  const normalised = pyPathStr(p);
  if (!normalised.startsWith("~")) return normalised;
  const slash = normalised.indexOf("/");
  const first = slash === -1 ? normalised : normalised.slice(0, slash);
  const rest = slash === -1 ? "" : normalised.slice(slash + 1);
  const home = first === "~" ? homedir() : userHome(first.slice(1));
  if (home === null || home === "") throw new Error("Could not determine home directory.");
  // posixpath.expanduser strips the home's trailing slash ('/' stays '/').
  const base = home.replace(/\/+$/, "") || "/";
  return pyPathStr(rest ? `${base}/${rest}` : base);
}
