/**
 * Contrôle de build Docker / Compose sans démon.
 * Le journal reprend le format BuildKit. Les images, les binaires et les
 * commandes sont ceux des images officielles réellement présentes sur OrbStack.
 */
import { binsForImage, evaluateRun, imageIsKnown, joinPath, normalizePath, resolvePath, seedImage } from "./docker-shell";

export type DockerLogLine = {
  stream: "stdout" | "stderr";
  text: string;
};

export type DockerBuildReport = {
  ok: boolean;
  command: string;
  lines: DockerLogLine[];
  error?: string;
};

export type DockerBuildMode = "image" | "compose";

const INSTRUCTIONS = new Set([
  "FROM",
  "RUN",
  "CMD",
  "LABEL",
  "MAINTAINER",
  "EXPOSE",
  "ENV",
  "ADD",
  "COPY",
  "ENTRYPOINT",
  "VOLUME",
  "USER",
  "WORKDIR",
  "ARG",
  "ONBUILD",
  "STOPSIGNAL",
  "HEALTHCHECK",
  "SHELL",
]);

const LAYER_INSTRUCTIONS = new Set(["FROM", "RUN", "COPY", "ADD", "WORKDIR"]);

type Instruction = {
  line: number;
  name: string;
  args: string;
};

type Stage = {
  name: string;
  from: string;
  instructions: Instruction[];
};

type ImageState = {
  bins: Set<string>;
  files: Map<string, string>;
  dirs: Set<string>;
  workdir: string;
};

type Yaml =
  | string
  | boolean
  | null
  | Yaml[]
  | { [key: string]: Yaml };

export function dockerBuildMode(exercise: {
  id: string;
  entryFile?: string;
}): DockerBuildMode {
  if (
    exercise.id.startsWith("docker-compose-") ||
    (exercise.entryFile ?? "").includes("compose")
  ) {
    return "compose";
  }
  return "image";
}

export function exerciseChecksDockerBuild(exercise: { id: string; templateId: string }): boolean {
  return exercise.templateId === "docker" && exercise.id.startsWith("docker");
}

export function lintDockerProject(
  files: Record<string, string>,
  mode: DockerBuildMode
): DockerBuildReport {
  return mode === "compose" ? lintCompose(files) : lintImage(files);
}

function lintImage(files: Record<string, string>): DockerBuildReport {
  const command = "docker build -t thor-lab:latest .";
  const dockerfile = readFile(files, "Dockerfile");
  if (dockerfile == null) {
    return fail(command, [
      out(`etudiant@thor:/lab$ ${command}`),
      err('ERROR: failed to solve: failed to read dockerfile: open Dockerfile: no such file or directory'),
    ], "open Dockerfile: no such file or directory");
  }

  const parsed = parseDockerfile(dockerfile);
  if (!parsed.ok) {
    return fail(command, [
      out(`etudiant@thor:/lab$ ${command}`),
      out('#0 building with "default" instance using docker driver'),
      out(""),
      out("#1 [internal] load build definition from Dockerfile"),
      out(`#1 transferring dockerfile: ${byteLength(dockerfile)}B done`),
      out("#1 DONE 0.0s"),
      err(parsed.frame),
      err(`ERROR: failed to solve: ${parsed.message}`),
    ], parsed.message);
  }

  const context = buildContext(files);
  const lines: DockerLogLine[] = [
    out(`etudiant@thor:/lab$ ${command}`),
    out('#0 building with "default" instance using docker driver'),
    out(""),
    out("#1 [internal] load build definition from Dockerfile"),
    out(`#1 transferring dockerfile: ${byteLength(dockerfile)}B done`),
    out("#1 DONE 0.0s"),
  ];

  let step = 2;
  const contextBytes = context.files.reduce((sum, file) => sum + byteLength(file.content), 0);
  const imageRef = (image: string) => {
    const digest = fakeDigest(image);
    return {
      name: image.includes("/") ? image : `docker.io/library/${image}`,
      digest,
    };
  };

  const declaredStages = new Set<string>();
  for (let index = 0; index < parsed.stages.length; index++) {
    const stage = parsed.stages[index]!;
    const ref = imageRef(stage.from);
    const baseIsStage = declaredStages.has(stage.from) || (/^\d+$/.test(stage.from) && Number(stage.from) < index);
    lines.push(out(`#${step} [internal] load metadata for ${ref.name}`));
    if (!baseIsStage && !imageIsKnown(stage.from)) {
      lines.push(err(`#${step} ERROR: failed to resolve source metadata for ${ref.name}: not found`));
      const message = `failed to solve: ${ref.name}: not found`;
      lines.push(err(`ERROR: ${message}`));
      return fail(command, lines, message);
    }
    lines.push(out(`#${step} DONE 0.4s`));
    step += 1;
    declaredStages.add(stage.name);
  }

  lines.push(out(`#${step} [internal] load .dockerignore`));
  lines.push(out(`#${step} transferring context: ${byteLength(readFile(files, ".dockerignore") ?? "")}B done`));
  lines.push(out(`#${step} DONE 0.0s`));
  step += 1;

  lines.push(out(`#${step} [internal] load build context`));
  lines.push(out(`#${step} transferring context: ${formatBytes(contextBytes)} done`));
  lines.push(out(`#${step} DONE 0.0s`));
  step += 1;

  const contextMap = new Map(context.files.map((file) => [file.path, file.content]));
  const stageStates = new Map<string, ImageState>();
  const stageOrder: ImageState[] = [];
  for (const stage of parsed.stages) {
    const previous = stageStates.get(stage.from) ?? (/^\d+$/.test(stage.from) ? stageOrder[Number(stage.from)] : undefined);
    const state: ImageState = previous
      ? cloneImageState(previous)
      : { bins: binsForImage(stage.from), ...seedImage(stage.from), workdir: "/" };
    const layers = stage.instructions.filter((item) => LAYER_INSTRUCTIONS.has(item.name));
    const total = Math.max(layers.length, 1);
    let index = 0;
    const stageLabel = stage.name || "stage-1";
    for (const instruction of stage.instructions) {
      if (!LAYER_INSTRUCTIONS.has(instruction.name)) continue;
      index += 1;
      const args = substitute(instruction.args, parsed.args);
      const prefix = `#${step} [${stageLabel} ${index}/${total}]`;
      lines.push(out(`${prefix} ${instruction.name} ${args}`.trim()));

      if (instruction.name === "WORKDIR") {
        state.workdir = resolvePath(args.trim() || "/", state.workdir);
        state.dirs.add(state.workdir);
        lines.push(out(`#${step} DONE 0.0s`));
      } else if (instruction.name === "COPY" || instruction.name === "ADD") {
        const copyError = applyCopy(args, state, contextMap, stageStates, stageOrder);
        if (copyError) {
          lines.push(err(`#${step} ERROR: ${copyError}`));
          const message = `failed to solve: ${copyError}`;
          lines.push(err(`ERROR: ${message}`));
          return fail(command, lines, message);
        }
        lines.push(out(`#${step} DONE 0.0s`));
      } else if (instruction.name === "RUN") {
        const result = evaluateRun(args, state.bins, state.files, state.dirs, state.workdir);
        if (!result.ok) {
          for (const row of result.lines) lines.push(err(`#${step} ${row}`));
          lines.push(err(`#${step} ERROR: process "/bin/sh -c ${args.trim()}" did not complete successfully: exit code: ${result.code}`));
          const message = `failed to solve: process "/bin/sh -c ${args.trim()}" did not complete successfully: exit code: ${result.code}`;
          lines.push(err(`ERROR: ${message}`));
          return fail(command, lines, message);
        }
        for (const row of result.lines) lines.push(out(`#${step} ${row}`));
        lines.push(out(`#${step} DONE 1.2s`));
      } else {
        lines.push(out(`#${step} DONE 0.0s`));
      }
      step += 1;
    }
    stageStates.set(stage.name, state);
    stageOrder.push(state);
  }

  lines.push(out(`#${step} exporting to image`));
  lines.push(out(`#${step} exporting layers done`));
  lines.push(out(`#${step} writing image sha256:${fakeDigest(dockerfile)} done`));
  lines.push(out(`#${step} naming to docker.io/library/thor-lab:latest done`));
  lines.push(out(`#${step} DONE 0.1s`));
  return { ok: true, command, lines };
}

function lintCompose(files: Record<string, string>): DockerBuildReport {
  const command = "docker compose build";
  const compose = readFile(files, "docker-compose.yml") ?? readFile(files, "compose.yml");
  if (compose == null) {
    return fail(command, [
      out(`etudiant@thor:/lab$ ${command}`),
      err("open docker-compose.yml: no such file or directory"),
    ], "open docker-compose.yml: no such file or directory");
  }

  const parsed = parseComposeYaml(compose);
  if (!parsed.ok) {
    const message = `yaml: line ${parsed.line}: ${parsed.message}`;
    return fail(command, [
      out(`etudiant@thor:/lab$ ${command}`),
      err(message),
    ], message);
  }

  const configError = validateCompose(parsed.value, files);
  if (configError) {
    const message = `validating docker-compose.yml: ${configError}`;
    return fail(command, [
      out(`etudiant@thor:/lab$ ${command}`),
      err(message),
    ], message);
  }

  const lines: DockerLogLine[] = [out(`etudiant@thor:/lab$ ${command}`)];
  if (Object.prototype.hasOwnProperty.call(parsed.value, "version")) {
    lines.push(err(`time="2026-11-29T22:15:00Z" level=warning msg="docker-compose.yml: the attribute \`version\` is obsolete, it will be ignored, please remove it to avoid potential confusion"`));
  }

  const services = asMap(parsed.value.services);
  const buildable = Object.entries(services).filter(([, service]) => {
    const map = asMap(service);
    return map.build != null;
  });

  if (buildable.length === 0) {
    lines.push(err(`time="2026-11-29T22:15:01Z" level=warning msg="No services to build"`));
    lines.push(out(""));
    return { ok: true, command, lines };
  }

  const serviceLogs: DockerLogLine[] = [];
  for (const [name] of buildable) {
    const image = lintImage(files);
    if (!image.ok) {
      lines.push(...serviceLogs);
      lines.push(err(` => [${name}] ERROR: ${image.error ?? "build failed"}`));
      for (const line of image.lines) {
        if (line.text.startsWith("etudiant@thor:/lab$")) continue;
        if (line.text.startsWith("#0 building")) continue;
        lines.push(line);
      }
      return fail(command, lines, image.error ?? "build failed");
    }
    const body = image.lines.filter((line) => line.text.startsWith("#") || line.text.startsWith(" =>"));
    serviceLogs.push(out(` => [${name} internal] load build definition from Dockerfile`));
    serviceLogs.push(out(` => => transferring dockerfile: ${byteLength(readFile(files, "Dockerfile") ?? "")}B`));
    for (const line of body) {
      if (line.text.includes("exporting to image") || line.text.includes("naming to docker.io/library/thor-lab")) {
        continue;
      }
      if (line.text.includes("[internal] load") || line.text.includes("transferring") || line.text.includes("DONE")) {
        continue;
      }
      const pretty = line.text.replace(/^#\d+\s*/, " => ");
      serviceLogs.push({ stream: line.stream, text: pretty.startsWith(" =>") ? pretty : ` => ${pretty}` });
    }
    serviceLogs.push(out(` => [${name}] exporting to image`));
    serviceLogs.push(out(` => => naming to docker.io/library/lab-${name}:latest`));
  }
  lines.push(out(`[+] Building 2.4s (${buildable.length}/1) FINISHED`));
  lines.push(...serviceLogs);
  return { ok: true, command, lines };
}

function validateCompose(doc: { [key: string]: Yaml }, files: Record<string, string>): string | null {
  const services = doc.services;
  if (!services || typeof services !== "object" || Array.isArray(services)) {
    return "services must be a mapping";
  }
  const serviceMap = asMap(services);
  if (Object.keys(serviceMap).length === 0) return "services must not be empty";

  const networks = asMap(doc.networks);

  for (const [name, raw] of Object.entries(serviceMap)) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return `services.${name} must be a mapping`;
    }
    const service = asMap(raw);
    if (service.image == null && service.build == null) {
      return `service "${name}" has neither an image nor a build context specified`;
    }
    if (service.build != null && typeof service.build === "string" && service.build !== "." && service.build !== "./") {
      const prefix = service.build.replace(/^\.\//, "").replace(/\/$/, "");
      const exists = Object.keys(normalizeFiles(files)).some((path) => path === prefix || path.startsWith(`${prefix}/`));
      if (!exists) return `service "${name}": build path ${service.build} either does not exist, or is not accessible`;
    }
    if (service.ports != null && !Array.isArray(service.ports)) {
      return `services.${name}.ports must be a list`;
    }
    if (Array.isArray(service.ports)) {
      for (const port of service.ports) {
        if (typeof port !== "string" || !/^\d+(?::\d+)?(?:\/(?:tcp|udp))?$/.test(port)) {
          return `services.${name}.ports contains an invalid port "${String(port)}"`;
        }
      }
    }
    const dependsError = validateDependsOn(name, service.depends_on, serviceMap);
    if (dependsError) return dependsError;
    if (service.mem_limit != null && !/^\d+(\.\d+)?([kmg]i?b?)?$/i.test(String(service.mem_limit))) {
      return `'services[${name}].mem_limit' invalid size: '${String(service.mem_limit)}'`;
    }
    if (service.user != null && !String(service.user).trim()) {
      return `services.${name}.user must not be empty`;
    }
    if (service.networks != null) {
      const refs = Array.isArray(service.networks) ? service.networks.map(String) : Object.keys(asMap(service.networks));
      for (const network of refs) {
        if (!networks[network]) return `service "${name}" refers to undefined network "${network}"`;
      }
    }
    if (typeof service.restart === "string" && !["no", "always", "on-failure", "unless-stopped"].includes(service.restart)) {
      return `services.${name}.restart must be one of no, always, on-failure, unless-stopped`;
    }
    if (service.env_file != null) {
      const envFiles = Array.isArray(service.env_file) ? service.env_file.map(String) : [String(service.env_file)];
      for (const envFile of envFiles) {
        if (readFile(files, envFile.replace(/^\.\//, "")) == null) {
          return `service "${name}": env file ${envFile} not found`;
        }
      }
    }
    if (service.healthcheck != null) {
      const check = asMap(service.healthcheck);
      if (check.test == null && check.disable !== true) {
        return `services.${name}.healthcheck requires test`;
      }
    }
    if (service.profiles != null && !Array.isArray(service.profiles)) {
      return `services.${name}.profiles must be a list`;
    }
    if (service.build != null && typeof service.build === "object" && !Array.isArray(service.build)) {
      const build = asMap(service.build);
      if (build.args != null && (typeof build.args !== "object" || build.args == null)) {
        return `services.${name}.build.args must be a mapping or a list`;
      }
    }
  }
  return null;
}

function validateDependsOn(name: string, depends: Yaml | undefined, serviceMap: { [key: string]: Yaml }): string | null {
  if (depends == null) return null;
  if (Array.isArray(depends)) {
    for (const target of depends.map(String)) {
      if (!serviceMap[target]) return `service "${name}" depends on undefined service "${target}"`;
    }
    return null;
  }
  if (typeof depends !== "object") return `services.${name}.depends_on must be a list or a mapping`;
  for (const [target, rawDep] of Object.entries(depends)) {
    if (!serviceMap[target]) return `service "${name}" depends on undefined service "${target}"`;
    if (rawDep == null || typeof rawDep !== "object" || Array.isArray(rawDep)) continue;
    const condition = String(asMap(rawDep).condition ?? "");
    const allowed = ["service_started", "service_healthy", "service_completed_successfully"];
    if (condition && !allowed.includes(condition)) {
      return `services.${name}.depends_on.${target}.condition value must be one of '${allowed.join("', '")}'`;
    }
  }
  return null;
}

function parseDockerfile(source: string):
  | { ok: true; stages: Stage[]; args: Record<string, string> }
  | { ok: false; message: string; frame: string } {
  const physical = source.split(/\r?\n/);
  const logical: { text: string; line: number }[] = [];
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i] ?? "";
    const start = i + 1;
    while (text.trimEnd().endsWith("\\") && i + 1 < physical.length) {
      text = `${text.trimEnd().slice(0, -1)} ${physical[i + 1] ?? ""}`;
      i += 1;
    }
    logical.push({ text, line: start });
  }

  const instructions: Instruction[] = [];
  for (const entry of logical) {
    const trimmed = entry.text.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^([A-Za-z]+)\s*([\s\S]*)$/.exec(trimmed);
    if (!match) continue;
    const name = match[1]!.toUpperCase();
    const args = (match[2] ?? "").trim();
    if (!INSTRUCTIONS.has(name)) {
      const message = `dockerfile parse error on line ${entry.line}: unknown instruction: ${name}`;
      return { ok: false, message, frame: errorFrame(physical, entry.line) };
    }
    const jsonError = jsonFormError(name, args);
    if (jsonError) {
      const message = `dockerfile parse error on line ${entry.line}: ${jsonError}`;
      return { ok: false, message, frame: errorFrame(physical, entry.line) };
    }
    if (name === "EXPOSE" && args && !/^\d+(?:-\d+)?(?:\/(?:tcp|udp))?(?:\s+\d+(?:-\d+)?(?:\/(?:tcp|udp))?)*$/.test(args)) {
      const message = `dockerfile parse error on line ${entry.line}: EXPOSE requires a port number`;
      return { ok: false, message, frame: errorFrame(physical, entry.line) };
    }
    if ((name === "WORKDIR" || name === "USER" || name === "STOPSIGNAL") && !args) {
      const message = `dockerfile parse error on line ${entry.line}: ${name} requires an argument`;
      return { ok: false, message, frame: errorFrame(physical, entry.line) };
    }
    if (name === "CMD" || name === "ENTRYPOINT" || name === "RUN") {
      if (!args) {
        const message = `dockerfile parse error on line ${entry.line}: ${name} requires an argument`;
        return { ok: false, message, frame: errorFrame(physical, entry.line) };
      }
    }
    instructions.push({ line: entry.line, name, args });
  }

  if (!instructions.some((item) => item.name === "FROM")) {
    const message = "dockerfile parse error on line 1: no instruction FROM found";
    return { ok: false, message, frame: errorFrame(physical, 1) };
  }

  const argsMap: Record<string, string> = {};
  const stages: Stage[] = [];
  let current: Stage | null = null;
  for (const instruction of instructions) {
    if (instruction.name === "ARG") {
      const [key, ...rest] = instruction.args.split("=");
      if (key) argsMap[key.trim()] = rest.join("=").trim().replace(/^["']|["']$/g, "");
    }
    if (instruction.name !== "FROM") {
      if (!current) {
        if (instruction.name === "ARG") continue;
        const message = `dockerfile parse error on line ${instruction.line}: ${instruction.name} must follow a FROM`;
        return { ok: false, message, frame: errorFrame(physical, instruction.line) };
      }
      current.instructions.push(instruction);
      continue;
    }
    const from = parseFrom(instruction.args);
    if (!from.image) {
      const message = `dockerfile parse error on line ${instruction.line}: FROM requires an image`;
      return { ok: false, message, frame: errorFrame(physical, instruction.line) };
    }
    current = {
      name: from.stage || (stages.length === 0 ? "stage-0" : `stage-${stages.length + 1}`),
      from: substitute(from.image, argsMap),
      instructions: [instruction],
    };
    stages.push(current);
  }

  for (const stage of stages) {
    if (stage.from.includes("${") || /:-\w/.test(stage.from) || stage.from.endsWith(":")) {
      const message = `failed to solve: ${stage.from.includes("/") ? stage.from : `docker.io/library/${stage.from}`}: not found`;
      return { ok: false, message, frame: errorFrame(physical, stage.instructions[0]?.line ?? 1) };
    }
  }

  return { ok: true, stages, args: argsMap };
}

function parseFrom(args: string): { image: string; stage: string } {
  const tokens = args.split(/\s+/).filter(Boolean);
  const filtered: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "--platform") {
      i += 1;
      continue;
    }
    if (token.startsWith("--platform=")) continue;
    filtered.push(token);
  }
  const asIndex = filtered.findIndex((token) => token.toUpperCase() === "AS");
  if (asIndex >= 0) {
    return { image: filtered.slice(0, asIndex).join(" "), stage: filtered[asIndex + 1] ?? "" };
  }
  return { image: filtered.join(" "), stage: "" };
}

function jsonFormError(name: string, args: string): string | null {
  if (!args.startsWith("[")) return null;
  if (!["CMD", "ENTRYPOINT", "RUN", "COPY", "ADD", "SHELL", "VOLUME"].includes(name)) return null;
  try {
    const value = JSON.parse(args) as unknown;
    if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
      return "JSON array must contain only strings";
    }
    return null;
  } catch {
    return "parsing JSON array failed";
  }
}

function errorFrame(lines: string[], line: number): string {
  const start = Math.max(1, line - 2);
  const end = Math.min(lines.length, line + 2);
  const width = String(end).length;
  const body = [];
  for (let current = start; current <= end; current++) {
    const marker = current === line ? ">>>" : "   ";
    body.push(`${String(current).padStart(width, " ")} |${marker} ${lines[current - 1] ?? ""}`);
  }
  return [`Dockerfile:${line}`, "--------------------", ...body, "--------------------"].join("\n");
}

function cloneImageState(state: ImageState): ImageState {
  return {
    bins: new Set(state.bins),
    files: new Map(state.files),
    dirs: new Set(state.dirs),
    workdir: state.workdir,
  };
}

function applyCopy(
  args: string,
  state: ImageState,
  context: Map<string, string>,
  stages: Map<string, ImageState>,
  order: ImageState[],
): string | null {
  const fromMatch = /--from(?:=|\s+)(\S+)/.exec(args);
  let tokens: string[];
  try {
    tokens = args.startsWith("[")
      ? (JSON.parse(args) as string[])
      : args.split(/\s+/).filter((token) => token && !token.startsWith("--"));
  } catch {
    return "COPY requires a source and a destination";
  }
  if (tokens.length < 2) return "COPY requires a source and a destination";
  const destToken = tokens[tokens.length - 1]!;
  const sources = tokens.slice(0, -1);
  const destPath = resolvePath(destToken, state.workdir);
  const destIsDir = destToken.endsWith("/") || destToken === "." || destToken === "./" || state.dirs.has(destPath);

  if (fromMatch) {
    const fromName = fromMatch[1]!;
    const sourceState = stages.get(fromName) ?? (/^\d+$/.test(fromName) ? order[Number(fromName)] : undefined);
    if (!sourceState) return `invalid from flag value ${fromName}: stage not found`;
    for (const source of sources) {
      const key = source.startsWith("/") ? normalizePath(source) : joinPath(sourceState.workdir, source);
      if (sourceState.files.has(key)) {
        const base = key.split("/").pop() ?? key;
        writeImageFile(state, destIsDir ? joinPath(destPath, base) : destPath, sourceState.files.get(key) ?? "");
        continue;
      }
      const prefix = key.endsWith("/") ? key : `${key}/`;
      const nested = [...sourceState.files.entries()].filter(([path]) => path.startsWith(prefix));
      if (nested.length === 0) {
        return `failed to calculate checksum of ref ${fakeDigest(source).slice(0, 12)}: "${key}": not found`;
      }
      for (const [path, content] of nested) {
        writeImageFile(state, joinPath(destPath, path.slice(prefix.length)), content);
      }
    }
    return null;
  }

  if (sources.length > 1 && !destIsDir) {
    return "When using COPY with more than one source file, the destination must be a directory and end with a /";
  }

  for (const source of sources) {
    if (source === "." || source === "./") {
      for (const [path, content] of context) writeImageFile(state, joinPath(destPath, path), content);
      continue;
    }
    const relative = source.replace(/^\.\//, "");
    const matches = [...context.keys()].filter((path) => matchCopySource(path, relative));
    if (matches.length === 0) {
      if (source.includes("*") || source.includes("?")) return "COPY failed: no source files were specified";
      return `failed to calculate checksum of ref ${fakeDigest(source).slice(0, 12)}: "/${source.replace(/^\//, "")}": not found`;
    }
    for (const match of matches) {
      const target = destIsDir || matches.length > 1 ? joinPath(destPath, match.split("/").pop() ?? match) : destPath;
      writeImageFile(state, target, context.get(match) ?? "");
    }
  }
  return null;
}

function writeImageFile(state: ImageState, path: string, content: string) {
  const full = normalizePath(path);
  state.files.set(full, content);
  let parent = full.slice(0, full.lastIndexOf("/")) || "/";
  while (parent && parent !== "/") {
    state.dirs.add(parent);
    const next = parent.slice(0, parent.lastIndexOf("/"));
    if (!next || next === parent) break;
    parent = next;
  }
}

function matchCopySource(path: string, source: string): boolean {
  if (source.includes("*") || source.includes("?")) return globToRegExp(source).test(path);
  return path === source;
}

function buildContext(files: Record<string, string>): { files: { path: string; content: string }[]; paths: string[] } {
  const normalized = normalizeFiles(files);
  const ignore = (normalized[".dockerignore"] ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  const selected = Object.entries(normalized)
    .filter(([path]) => path !== "Dockerfile" && path !== ".dockerignore" && path !== "docker-compose.yml" && path !== "compose.yml")
    .filter(([path]) => !isIgnored(path, ignore))
    .map(([path, content]) => ({ path, content }));
  return { files: selected, paths: selected.map((file) => file.path) };
}

function isIgnored(path: string, patterns: string[]): boolean {
  let ignored = false;
  for (const pattern of patterns) {
    const negate = pattern.startsWith("!");
    const body = negate ? pattern.slice(1) : pattern;
    if (dockerIgnoreMatch(path, body)) ignored = !negate;
  }
  return ignored;
}

function dockerIgnoreMatch(path: string, pattern: string): boolean {
  const cleaned = pattern.replace(/\/$/, "");
  if (!cleaned) return false;
  if (cleaned.includes("*") || cleaned.includes("?")) {
    return globToRegExp(cleaned).test(path) || globToRegExp(cleaned).test(path.split("/").at(-1) ?? path);
  }
  return path === cleaned || path.startsWith(`${cleaned}/`) || path.split("/").includes(cleaned);
}

function globToRegExp(glob: string): RegExp {
  let source = "^";
  for (const char of glob) {
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${source}$`);
}

function substitute(value: string, args: Record<string, string>): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (full, braced: string | undefined, plain: string | undefined) => {
    const key = braced || plain || "";
    return key in args ? args[key]! : "";
  });
}

function parseComposeYaml(source: string):
  | { ok: true; value: { [key: string]: Yaml } }
  | { ok: false; line: number; message: string } {
  const root: { [key: string]: Yaml } = {};
  type Frame = {
    indent: number;
    map: { [key: string]: Yaml } | null;
    seq: Yaml[] | null;
    pendingKey: string | null;
  };
  const stack: Frame[] = [{ indent: -1, map: root, seq: null, pendingKey: null }];

  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index] ?? "";
    if (raw.includes("\t")) {
      return { ok: false, line: index + 1, message: "found a tab character where an indentation space is expected" };
    }
    const stripped = stripComment(raw).trimEnd();
    if (!stripped.trim()) continue;
    const indent = stripped.match(/^ */)?.[0].length ?? 0;
    const content = stripped.slice(indent);
    const lineNo = index + 1;

    while (stack.length > 1 && indent < stack[stack.length - 1]!.indent) {
      const closed = stack.pop()!;
      if (closed.pendingKey && closed.map) closed.map[closed.pendingKey] = {};
    }
    let frame = stack[stack.length - 1]!;
    if (frame.pendingKey && frame.map && indent > frame.indent) {
      if (content.startsWith("- ")) {
        const seq: Yaml[] = [];
        frame.map[frame.pendingKey] = seq;
        frame.pendingKey = null;
        frame = { indent, map: null, seq, pendingKey: null };
        stack.push(frame);
      } else {
        const map: { [key: string]: Yaml } = {};
        frame.map[frame.pendingKey] = map;
        frame.pendingKey = null;
        frame = { indent, map, seq: null, pendingKey: null };
        stack.push(frame);
      }
    }

    if (content.startsWith("- ")) {
      if (!frame.seq) return { ok: false, line: lineNo, message: "did not find expected '-' indicator" };
      const itemText = content.slice(2).trim();
      if (itemText.includes(":") && !itemText.startsWith('"') && !itemText.startsWith("'")) {
        const nested: { [key: string]: Yaml } = {};
        const [key, ...rest] = splitKey(itemText);
        const valueText = rest.join(":").trim();
        if (!key) return { ok: false, line: lineNo, message: "did not find expected key" };
        if (!valueText) {
          frame.seq.push(nested);
          stack.push({ indent: indent + 2, map: nested, seq: null, pendingKey: key });
        } else {
          nested[key] = parseInline(valueText) ?? parseScalar(valueText);
          frame.seq.push(nested);
        }
      } else {
        frame.seq.push(parseScalar(itemText));
      }
      continue;
    }

    if (!frame.map) return { ok: false, line: lineNo, message: "mapping values are not allowed in this context" };
    if (frame.pendingKey) frame.map[frame.pendingKey] = {};
    if (!content.includes(":")) return { ok: false, line: lineNo, message: "did not find expected key" };
    const [key, ...rest] = splitKey(content);
    if (!key) return { ok: false, line: lineNo, message: "did not find expected key" };
    const valueText = rest.join(":").trim();
    if (!valueText) {
      frame.pendingKey = key;
      continue;
    }
    frame.map[key] = parseInline(valueText) ?? parseScalar(valueText);
    frame.pendingKey = null;
  }

  const last = stack[stack.length - 1];
  if (last?.pendingKey && last.map) last.map[last.pendingKey] = {};
  return { ok: true, value: root };
}

function splitKey(content: string): string[] {
  const match = /^("[^"]*"|'[^']*'|[^:]+):(.*)$/.exec(content);
  if (!match) return [content];
  return [unquote(match[1]!.trim()), match[2] ?? ""];
}

function parseInline(value: string): Yaml | undefined {
  const trimmed = value.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return undefined;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return inner.split(",").map((part) => parseScalar(part.trim()));
}

function parseScalar(value: string): Yaml {
  const trimmed = unquote(value.trim());
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null" || trimmed === "~") return null;
  return trimmed;
}

function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "#" && (i === 0 || line[i - 1] === " ")) return line.slice(0, i);
  }
  return line;
}

function unquote(value: string): string {
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function asMap(value: Yaml | undefined): { [key: string]: Yaml } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value;
}

function normalizeFiles(files: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [path, content] of Object.entries(files)) {
    result[path.replace(/^\/+/, "")] = content;
  }
  return result;
}

function readFile(files: Record<string, string>, name: string): string | null {
  const normalized = normalizeFiles(files);
  return normalized[name] ?? null;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value}B`;
  return `${(value / 1024).toFixed(2)}kB`;
}

function fakeDigest(value: string): string {
  let hash = 2166136261;
  let digest = "";
  for (let round = 0; round < 8; round++) {
    hash ^= Math.imul(round + 1, 0x9e3779b9);
    for (let i = 0; i < value.length; i++) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    digest += (hash >>> 0).toString(16).padStart(8, "0");
  }
  return digest;
}

function out(text: string): DockerLogLine {
  return { stream: "stdout", text };
}

function err(text: string): DockerLogLine {
  return { stream: "stderr", text };
}

function fail(command: string, lines: DockerLogLine[], error: string): DockerBuildReport {
  return { ok: false, command, lines, error };
}
