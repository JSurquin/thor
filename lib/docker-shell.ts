import { ALPINE_PACKAGES } from "./docker-alpine-packages";
import { IMAGE_DIRS, IMAGE_EMPTY, IMAGE_FILES } from "./docker-image-files";
import { IMAGE_BINS, KNOWN_TAGS } from "./docker-known-images";

const TAGS = new Map(Object.entries(KNOWN_TAGS).map(([repo, tags]) => [repo, new Set(tags)]));
const BINS = new Map(Object.entries(IMAGE_BINS).map(([repo, bins]) => [repo, bins]));

export type ShellResult = {
  ok: boolean;
  code: number;
  lines: string[];
};

export function imageIsKnown(image: string): boolean {
  return canonical(image) != null && (image.trim() === "scratch" || familyOf(image) != null && tagExists(image));
}

export function binsForImage(image: string): Set<string> {
  if (image.trim() === "scratch") return new Set();
  const family = familyOf(image);
  const names = family ? BINS.get(family) : undefined;
  return new Set(names ?? []);
}

export function seedImage(image: string): { files: Map<string, string>; dirs: Set<string> } {
  const dirs = new Set<string>(["/"]);
  const files = new Map<string, string>();
  const family = familyOf(image);
  if (!family) return { files, dirs };
  for (const path of (IMAGE_DIRS[family] ?? "").split("\n")) if (path) dirs.add(path);
  for (const path of (IMAGE_FILES[family] ?? "").split("\n")) if (path) files.set(path, "x");
  for (const path of (IMAGE_EMPTY[family] ?? "").split("\n")) if (path) files.set(path, "");
  return { files, dirs };
}

function tagExists(image: string): boolean {
  const parsed = canonical(image);
  if (!parsed || parsed.repo === "scratch") return parsed?.repo === "scratch";
  return TAGS.get(parsed.repo)?.has(parsed.tag) ?? false;
}

function familyOf(image: string): string | null {
  const parsed = canonical(image);
  if (!parsed || parsed.repo === "scratch") return null;
  if (parsed.repo === "busybox") return "alpine";
  return BINS.has(parsed.repo) ? parsed.repo : null;
}

function canonical(image: string): { repo: string; tag: string } | null {
  let name = image.trim();
  if (!name || name.includes("${") || name.endsWith(":") || name.startsWith(":")) return null;
  if (name === "scratch") return { repo: "scratch", tag: "" };
  name = name.replace(/^docker\.io\//, "");
  if (name.startsWith("library/")) name = name.slice("library/".length);
  if (name.includes("/") || name.includes("@")) return null;
  const colon = name.indexOf(":");
  const repo = colon === -1 ? name : name.slice(0, colon);
  const tag = colon === -1 ? "latest" : name.slice(colon + 1);
  if (!repo || !tag) return null;
  return { repo, tag };
}

export function evaluateRun(
  script: string,
  bins: Set<string>,
  files: Map<string, string>,
  dirs: Set<string>,
  workdir: string,
  depth = 0,
): ShellResult {
  if (!bins.has("sh")) {
    return {
      ok: false,
      code: 127,
      lines: ['0.041 runc run failed: unable to start container process: exec: "/bin/sh": stat /bin/sh: no such file or directory'],
    };
  }
  let code = 0;
  const lines: string[] = [];
  for (const segment of splitShell(script)) {
    if (segment.op === "&&" && code !== 0) continue;
    if (segment.op === "||" && code === 0) continue;
    const result = evalPipeline(segment.cmd, bins, files, dirs, workdir, depth);
    code = result.code;
    lines.push(...result.lines);
  }
  return { ok: code === 0, code, lines };
}

function evalPipeline(
  command: string,
  bins: Set<string>,
  files: Map<string, string>,
  dirs: Set<string>,
  workdir: string,
  depth: number,
): ShellResult {
  const parts = splitChar(command, "|").map((part) => part.trim()).filter(Boolean);
  let code = 0;
  const lines: string[] = [];
  for (const part of parts) {
    const result = evalCommand(part, bins, files, dirs, workdir, depth);
    code = result.code;
    lines.push(...result.lines);
  }
  return { ok: code === 0, code, lines };
}

function evalCommand(
  command: string,
  bins: Set<string>,
  files: Map<string, string>,
  dirs: Set<string>,
  workdir: string,
  depth: number,
): ShellResult {
  const args = argv(stripRedirects(command));
  let index = 0;
  while (index < args.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(args[index] ?? "")) index += 1;
  const argvRest = args.slice(index);
  if (argvRest.length === 0) return { ok: true, code: 0, lines: [] };
  const cmd = argvRest[0]!;
  const rest = argvRest.slice(1);

  if ((cmd === "sh" || cmd === "ash" || cmd === "bash") && rest.includes("-c")) {
    if (!bins.has(cmd)) return missing(cmd);
    if (depth > 6) return { ok: false, code: 1, lines: ["0.020 shell recursion limit"] };
    const script = rest[rest.indexOf("-c") + 1] ?? "";
    return evaluateRun(script, bins, files, dirs, workdir, depth + 1);
  }
  if (cmd === "echo" || cmd === "true" || cmd === ":" || cmd === "pwd") return { ok: true, code: 0, lines: [] };
  if (cmd === "false") return { ok: false, code: 1, lines: [] };
  if (cmd === "exit") {
    const code = Number(rest[0] ?? "0");
    return { ok: code === 0, code: Number.isFinite(code) ? code : 1, lines: [] };
  }
  if (cmd === "cd") {
    const target = resolvePath(rest[0] ?? workdir, workdir);
    const ok = isDir(target, files, dirs);
    return { ok, code: ok ? 0 : 1, lines: ok ? [] : [`0.020 cd: can't cd to ${rest[0] ?? ""}`] };
  }
  if (cmd === "test" || cmd === "[") {
    const expr = cmd === "[" ? rest.slice(0, rest[rest.length - 1] === "]" ? -1 : undefined) : rest;
    const ok = evalTest(expr, files, dirs, workdir);
    return { ok, code: ok ? 0 : 1, lines: [] };
  }
  if (cmd === "npm" || cmd === "npx" || cmd === "yarn" || cmd === "yarnpkg" || cmd === "node" || cmd === "corepack") {
    if (!bins.has(cmd)) return missing(cmd);
    if (cmd === "node") return evalNode(rest);
    if (cmd === "npm") return evalNpm(rest, bins, files, dirs, workdir, depth);
    return { ok: true, code: 0, lines: [] };
  }
  if (cmd === "apk") {
    if (!bins.has("apk")) return missing(cmd);
    return evalApk(rest, bins, files);
  }
  if (cmd === "curl" || cmd === "wget") {
    if (!bins.has(cmd)) return missing(cmd);
    const operands = pathArgs(rest);
    if (operands.length === 0) return { ok: true, code: 0, lines: [] };
    const urls = operands.filter((arg) => /^[a-z][a-z0-9+.-]*:\/\//i.test(arg));
    if (urls.length === 0) return { ok: false, code: 2, lines: [`0.020 ${cmd}: no URL specified`] };
    for (const url of urls) {
      const host = hostOf(url);
      const reserved = !host || host === "localhost" || host.endsWith(".invalid") || host.endsWith(".localhost") || host.endsWith(".test");
      if (reserved) return { ok: false, code: 6, lines: [`0.180 ${cmd}: (6) Could not resolve host: ${host || url}`] };
    }
    return { ok: true, code: 0, lines: [] };
  }
  if (cmd === "command" || cmd === "type" || cmd === "which") {
    if (cmd !== "command" && !bins.has(cmd)) return missing(cmd);
    const name = pathArgs(rest)[0];
    const found = Boolean(name && (bins.has(name) || files.has(resolvePath(name, workdir))));
    return { ok: found, code: found ? 0 : 1, lines: [] };
  }
  const fileResult = evalFileCommand(cmd, rest, bins, files, dirs, workdir);
  if (fileResult) return fileResult;
  if (cmd.startsWith("/")) {
    const base = cmd.split("/").pop() ?? cmd;
    if (bins.has(base) || files.has(cmd)) return { ok: true, code: 0, lines: [] };
    return missing(cmd);
  }
  if (bins.has(cmd) || files.has(resolvePath(cmd, workdir))) return { ok: true, code: 0, lines: [] };
  return missing(cmd);
}

function evalNode(args: string[]): ShellResult {
  if (args[0] === "-e") {
    const code = args[1] ?? "";
    const exit = /process\.exit\(\s*(\d+)\s*\)/.exec(code);
    if (exit && exit[1] !== "0") return { ok: false, code: Number(exit[1]), lines: [] };
    if (/\bthrow\b/.test(code)) return { ok: false, code: 1, lines: ["0.120 Uncaught exception"] };
  }
  return { ok: true, code: 0, lines: [] };
}

function evalNpm(
  args: string[],
  bins: Set<string>,
  files: Map<string, string>,
  dirs: Set<string>,
  workdir: string,
  depth: number,
): ShellResult {
  const pkgPath = joinPath(workdir, "package.json");
  const pkgText = files.get(pkgPath);
  if (pkgText == null) {
    return {
      ok: false,
      code: 1,
      lines: [
        "0.102 npm error code ENOENT",
        "0.102 npm error syscall open",
        `0.102 npm error path ${pkgPath}`,
        "0.102 npm error errno -2",
        `0.102 npm error enoent Could not read package.json: Error: ENOENT: no such file or directory, open '${pkgPath}'`,
      ],
    };
  }
  let pkg: { scripts?: Record<string, string> };
  try {
    pkg = JSON.parse(pkgText) as { scripts?: Record<string, string> };
  } catch {
    return { ok: false, code: 1, lines: ["0.080 npm error code EJSONPARSE", "0.080 npm error JSON.parse Invalid package.json"] };
  }
  const sub = args[0] ?? "";
  const hasLock = files.has(joinPath(workdir, "package-lock.json")) || files.has(joinPath(workdir, "npm-shrinkwrap.json"));
  if (sub === "ci") {
    if (!hasLock) {
      return {
        ok: false,
        code: 1,
        lines: [
          "0.184 npm error code EUSAGE",
          "0.184 npm error",
          "0.184 npm error The `npm ci` command can only install with an existing package-lock.json or npm-shrinkwrap.json",
          "0.185 npm error A complete log of this run can be found in: /root/.npm/_logs/debug-0.log",
        ],
      };
    }
    return { ok: true, code: 0, lines: ["0.412 npm warn config production Use `--omit=dev` instead.", "1.104 added 1 package in 1s"] };
  }
  if (sub === "install" || sub === "i") return { ok: true, code: 0, lines: ["1.004 added 1 package, and audited 2 packages in 1s"] };
  const scriptName = sub === "start" || sub === "test" || sub === "restart" ? sub : sub === "run" ? args[1] ?? "" : "";
  if (sub === "run" || sub === "start" || sub === "test") {
    const script = pkg.scripts?.[scriptName];
    if (!scriptName || script == null) {
      return { ok: false, code: 1, lines: [`0.090 npm error Missing script: "${scriptName || "run"}"`] };
    }
    if (depth > 6) return { ok: false, code: 1, lines: ["0.020 npm recursion limit"] };
    const result = evaluateRun(script, bins, files, dirs, workdir, depth + 1);
    return { ...result, lines: ["0.210", `0.210 > ${script}`, ...result.lines] };
  }
  return { ok: true, code: 0, lines: [] };
}

function evalApk(args: string[], bins: Set<string>, files: Map<string, string>): ShellResult {
  const sub = args[0];
  if (sub !== "add") return { ok: sub === "update" || sub === "info", code: sub === "update" || sub === "info" ? 0 : 1, lines: [] };
  const packages = args.slice(1).filter((arg) => !arg.startsWith("-")).map((arg) => arg.split("=")[0] ?? arg);
  if (packages.length === 0) return { ok: false, code: 1, lines: ["0.040 apk: no packages specified"] };
  for (const name of packages) {
    if (!ALPINE_PACKAGES.has(name)) {
      return { ok: false, code: 1, lines: [`0.220 ERROR: unable to select packages:`, `0.220   ${name} (no such package)`] };
    }
  }
  for (const name of packages) {
    bins.add(name);
    files.set(`/usr/bin/${name}`, "x");
  }
  return { ok: true, code: 0, lines: ["0.880 OK: 12 MiB in 18 packages"] };
}

function evalFileCommand(
  cmd: string,
  rest: string[],
  bins: Set<string>,
  files: Map<string, string>,
  dirs: Set<string>,
  workdir: string,
): ShellResult | null {
  const readers = new Set(["cat", "head", "tail", "wc", "stat"]);
  const lookups = new Set(["ls", "chmod", "chown", ...readers]);
  if (!lookups.has(cmd) && cmd !== "mkdir" && cmd !== "rm" && cmd !== "touch" && cmd !== "cp" && cmd !== "mv") return null;
  if (!bins.has(cmd)) return missing(cmd);
  const paths = pathArgs(rest);
  if (cmd === "mkdir") {
    const parents = rest.some((arg) => arg === "-p" || arg === "--parents" || (arg.startsWith("-") && arg.includes("p")));
    for (const path of paths) {
      const full = resolvePath(path, workdir);
      if (files.has(full)) return { ok: false, code: 1, lines: [`0.020 mkdir: can't create directory '${path}': File exists`] };
      const parent = full.split("/").slice(0, -1).join("/") || "/";
      if (!parents && !isDir(parent, files, dirs)) {
        return { ok: false, code: 1, lines: [`0.020 mkdir: can't create directory '${path}': No such file or directory`] };
      }
      dirs.add(full);
    }
    return { ok: paths.length > 0, code: paths.length > 0 ? 0 : 1, lines: [] };
  }
  if (cmd === "touch") {
    for (const path of paths) {
      const full = resolvePath(path, workdir);
      const parent = full.split("/").slice(0, -1).join("/") || "/";
      if (!isDir(parent, files, dirs)) return { ok: false, code: 1, lines: [`0.020 touch: ${path}: No such file or directory`] };
      if (!files.has(full)) files.set(full, "");
    }
    return { ok: paths.length > 0, code: paths.length > 0 ? 0 : 1, lines: [] };
  }
  if (cmd === "rm") {
    const force = rest.some((arg) => arg.startsWith("-") && arg.includes("f"));
    for (const path of paths) {
      const full = resolvePath(path, workdir);
      if (!exists(full, files, dirs)) {
        if (force) continue;
        return { ok: false, code: 1, lines: [`0.020 rm: can't remove '${path}': No such file or directory`] };
      }
      files.delete(full);
    }
    return { ok: true, code: 0, lines: [] };
  }
  if (cmd === "cp" || cmd === "mv") {
    if (paths.length < 2) return { ok: false, code: 1, lines: [`0.020 ${cmd}: missing file operand`] };
    const dest = resolvePath(paths[paths.length - 1]!, workdir);
    for (const path of paths.slice(0, -1)) {
      const full = resolvePath(path, workdir);
      if (!files.has(full)) return { ok: false, code: 1, lines: [`0.020 ${cmd}: can't stat '${path}': No such file or directory`] };
      const target = isDir(dest, files, dirs) ? joinPath(dest, full.split("/").pop() ?? "") : dest;
      files.set(target, files.get(full) ?? "");
      if (cmd === "mv") files.delete(full);
    }
    return { ok: true, code: 0, lines: [] };
  }
  if (paths.length === 0) return { ok: cmd === "ls", code: cmd === "ls" ? 0 : 1, lines: [] };
  for (const path of paths) {
    const full = resolvePath(path, workdir);
    const ok = readers.has(cmd) ? files.has(full) : exists(full, files, dirs);
    if (!ok) return { ok: false, code: 1, lines: [`0.020 ${cmd}: ${path}: No such file or directory`] };
  }
  return { ok: true, code: 0, lines: [] };
}

function hostOf(url: string): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]+)/i.exec(url);
  const authority = (match?.[1] ?? "").replace(/^.*@/, "");
  return authority.replace(/:\d+$/, "").toLowerCase();
}

function pathArgs(args: string[]): string[] {
  const paths: string[] = [];
  for (const arg of args) {
    if (arg === "--") continue;
    if (arg.startsWith("-")) continue;
    paths.push(arg);
  }
  return paths;
}

function exists(path: string, files: Map<string, string>, dirs: Set<string>): boolean {
  return files.has(path) || isDir(path, files, dirs);
}

function evalTest(expr: string[], files: Map<string, string>, dirs: Set<string>, workdir: string): boolean {
  if (expr.length === 0) return false;
  if (expr.length === 1) return expr[0] !== "";
  if (expr.length === 2 && (expr[0] === "-f" || expr[0] === "-e" || expr[0] === "-s")) {
    const path = resolvePath(expr[1]!, workdir);
    if (expr[0] === "-e") return exists(path, files, dirs);
    const content = files.get(path);
    if (content == null) return false;
    return expr[0] === "-f" || content.length > 0;
  }
  if (expr.length === 2 && expr[0] === "-d") return isDir(resolvePath(expr[1]!, workdir), files, dirs);
  if (expr.length === 2 && expr[0] === "-n") return (expr[1] ?? "") !== "";
  if (expr.length === 2 && expr[0] === "-z") return (expr[1] ?? "") === "";
  if (expr.length === 3 && (expr[1] === "=" || expr[1] === "==")) return expr[0] === expr[2];
  if (expr.length === 3 && expr[1] === "!=") return expr[0] !== expr[2];
  return false;
}

function missing(cmd: string): ShellResult {
  return { ok: false, code: 127, lines: [`0.087 /bin/sh: ${cmd}: not found`] };
}

function isDir(path: string, files: Map<string, string>, dirs: Set<string>): boolean {
  if (path === "/" || dirs.has(path)) return true;
  const prefix = path.endsWith("/") ? path : `${path}/`;
  for (const file of files.keys()) if (file.startsWith(prefix)) return true;
  return false;
}

export function resolvePath(input: string, workdir: string): string {
  return input.startsWith("/") ? normalizePath(input) : joinPath(workdir, input);
}

export function joinPath(dir: string, extra: string): string {
  return normalizePath(`${dir.endsWith("/") ? dir.slice(0, -1) : dir}/${extra}`);
}

export function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

type Segment = { op: null | "&&" | "||" | ";"; cmd: string };

function splitShell(input: string): Segment[] {
  const segments: Segment[] = [];
  let buf = "";
  let quote: string | null = null;
  let op: Segment["op"] = null;
  const push = (next: Segment["op"]) => {
    if (buf.trim()) segments.push({ op, cmd: buf.trim() });
    buf = "";
    op = next;
  };
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quote) {
      buf += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      buf += char;
      continue;
    }
    if (char === "&" && input[i + 1] === "&") {
      push("&&");
      i += 1;
      continue;
    }
    if (char === "|" && input[i + 1] === "|") {
      push("||");
      i += 1;
      continue;
    }
    if (char === ";") {
      push(";");
      continue;
    }
    buf += char;
  }
  if (buf.trim()) segments.push({ op, cmd: buf.trim() });
  return segments;
}

function splitChar(input: string, separator: string): string[] {
  const parts: string[] = [];
  let buf = "";
  let quote: string | null = null;
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    if (quote) {
      buf += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      buf += char;
      continue;
    }
    if (char === separator && input[i + 1] !== separator && input[i - 1] !== separator) {
      parts.push(buf);
      buf = "";
      continue;
    }
    buf += char;
  }
  parts.push(buf);
  return parts;
}

function argv(command: string): string[] {
  const args: string[] = [];
  let buf = "";
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote) {
      if (char === quote) quote = null;
      else buf += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (buf) args.push(buf);
      buf = "";
      continue;
    }
    buf += char;
  }
  if (buf) args.push(buf);
  return args;
}

function stripRedirects(command: string): string {
  let out = "";
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const char = command[i]!;
    if (quote) {
      out += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      out += char;
      continue;
    }
    if (char === ">" || char === "<") {
      if (char === ">" && /[0-9]$/.test(out)) out = out.replace(/[0-9]$/, "");
      if (command[i + 1] === ">" || command[i + 1] === "&") i += 1;
      while (i + 1 < command.length && /\s/.test(command[i + 1]!)) i += 1;
      if (command[i + 1] === "&") {
        i += 1;
        while (i + 1 < command.length && /[0-9]/.test(command[i + 1]!)) i += 1;
      } else {
        while (i + 1 < command.length && !/\s/.test(command[i + 1]!)) i += 1;
      }
      continue;
    }
    out += char;
  }
  return out;
}
