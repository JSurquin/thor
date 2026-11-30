import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { dockerBuildMode, lintDockerProject } from "./docker-build";
import { DOCKER_EXERCISE_IDS, solveLikeStudent } from "./docker-student-solutions";
import { getExerciseById, getExerciseInitialFiles } from "./exercises";

const enabled = process.env.DOCKER_LIVE === "1";

function materialize(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "thor-docker-"));
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path.replace(/^\//, ""));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function runDocker(dir: string, mode: "image" | "compose"): { ok: boolean; output: string } {
  try {
    const output =
      mode === "compose"
        ? execFileSync(
            "docker",
            ["compose", "-p", "thorlive", "build", "--progress=plain"],
            { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
          )
        : execFileSync(
            "docker",
            ["build", "--progress=plain", "-t", "thor-live:latest", "."],
            { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
          );
    return { ok: true, output };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      output: `${failed.stdout ?? ""}\n${failed.stderr ?? ""}\n${failed.message ?? ""}`,
    };
  }
}

describe.skipIf(!enabled)("build Docker réel via OrbStack", () => {
  it(
    "le départ et la correction collent au contrôle du navigateur",
    () => {
      const mismatches: string[] = [];
      for (const id of DOCKER_EXERCISE_IDS) {
        const exercise = getExerciseById(id);
        if (!exercise) {
          mismatches.push(`${id}: introuvable`);
          continue;
        }
        const initial = getExerciseInitialFiles(exercise);
        const mode = dockerBuildMode(exercise);
        const variants = {
          départ: initial,
          corrigé: solveLikeStudent(id, initial),
        };
        for (const [label, files] of Object.entries(variants)) {
          const expected = lintDockerProject(files, mode).ok;
          const dir = materialize(files);
          const real = runDocker(dir, mode);
          rmSync(dir, { recursive: true, force: true });
          if (real.ok !== expected) {
            const tail = real.output.trim().split("\n").slice(-12).join("\n");
            mismatches.push(`${id} ${label}: navigateur=${expected} docker=${real.ok}\n${tail}`);
          }
        }
      }
      expect(mismatches, mismatches.join("\n\n")).toEqual([]);
    },
    20 * 60 * 1000,
  );

  it(
    "les erreurs possibles d'un élève collent au démon",
    () => {
      const pkg = {
        "/package.json": `${JSON.stringify({
          name: "thor-lab",
          version: "1.0.0",
          scripts: { build: "node -e \"process.stdout.write('build ok')\"", start: "node index.js" },
        })}\n`,
        "/package-lock.json": '{ "name": "thor-lab", "lockfileVersion": 3, "packages": { "": { "name": "thor-lab", "version": "1.0.0" } } }\n',
        "/index.js": "console.log('ok');\n",
      };
      const cases: { name: string; files: Record<string, string>; mode?: "image" | "compose" }[] = [
        { name: "npm ci avant COPY", files: { "/Dockerfile": "FROM node:20-alpine\nRUN npm ci\n" } },
        { name: "curl absent de node", files: { "/Dockerfile": "FROM node:20-alpine\nRUN curl -I https://example.com\n" } },
        { name: "curl présent sur nginx", files: { "/Dockerfile": "FROM nginx:alpine\nRUN curl -fsS -o /dev/null https://example.com\n" } },
        { name: "false", files: { "/Dockerfile": "FROM node:20-alpine\nRUN false\n" } },
        { name: "false puis echo", files: { "/Dockerfile": "FROM node:20-alpine\nRUN false; echo ok\n" } },
        { name: "echo et false", files: { "/Dockerfile": "FROM node:20-alpine\nRUN echo ok && false\n" } },
        { name: "false ou echo", files: { "/Dockerfile": "FROM node:20-alpine\nRUN false || echo ok\n" } },
        { name: "tag inconnu", files: { "/Dockerfile": "FROM node:20-alpne\n" } },
        { name: "nginx seul", files: { "/Dockerfile": "FROM nginx:alpine\nEXPOSE 80\n" } },
        { name: "wget sur node", files: { "/Dockerfile": "FROM node:20-alpine\nRUN wget -q -O /dev/null https://example.com\n" } },
        { name: "exit 1", files: { "/Dockerfile": "FROM node:20-alpine\nRUN exit 1\n" } },
        { name: "exit 0", files: { "/Dockerfile": "FROM node:20-alpine\nRUN exit 0\n" } },
        { name: "apk curl puis curl", files: { "/Dockerfile": "FROM node:20-alpine\nRUN apk add --no-cache curl && curl --version\n" } },
        { name: "apk paquet inconnu", files: { "/Dockerfile": "FROM node:20-alpine\nRUN apk add --no-cache not-a-real-package-xyz\n" } },
        { name: "npm run absent", files: { ...pkg, "/Dockerfile": "FROM node:20-alpine\nWORKDIR /app\nCOPY package.json ./\nRUN npm run missing\n" } },
        { name: "npm run build", files: { ...pkg, "/Dockerfile": "FROM node:20-alpine\nWORKDIR /app\nCOPY package*.json ./\nCOPY index.js ./\nRUN npm ci\nRUN npm run build\n" } },
        { name: "test fichier absent", files: { "/Dockerfile": "FROM node:20-alpine\nRUN test -f package.json\n" } },
        { name: "test fichier copié", files: { ...pkg, "/Dockerfile": "FROM node:20-alpine\nWORKDIR /app\nCOPY package.json ./\nRUN test -f package.json\n" } },
        { name: "scratch sans shell", files: { "/Dockerfile": "FROM scratch\nRUN echo ok\n" } },
        { name: "stage inconnu", files: { "/Dockerfile": "FROM nginx:alpine\nCOPY --from=builder /app/index.js /x\n" } },
        { name: "node exit 2", files: { "/Dockerfile": "FROM node:20-alpine\nRUN node -e \"process.exit(2)\"\n" } },
        { name: "ls absent", files: { "/Dockerfile": "FROM node:20-alpine\nRUN ls /no/such\n" } },
        { name: "ls /bin", files: { "/Dockerfile": "FROM node:20-alpine\nRUN ls /bin\n" } },
        { name: "cat os-release", files: { "/Dockerfile": "FROM node:20-alpine\nRUN cat /etc/os-release\n" } },
        { name: "cat absent", files: { "/Dockerfile": "FROM node:20-alpine\nRUN cat /no/such\n" } },
        { name: "test -f /bin/sh", files: { "/Dockerfile": "FROM node:20-alpine\nRUN test -f /bin/sh\n" } },
        { name: "mkdir puis test", files: { "/Dockerfile": "FROM node:20-alpine\nRUN mkdir /tmp/lab && test -d /tmp/lab\n" } },
        { name: "rm absent", files: { "/Dockerfile": "FROM node:20-alpine\nRUN rm /nope\n" } },
        { name: "command -v npm", files: { "/Dockerfile": "FROM node:20-alpine\nRUN command -v npm\n" } },
        { name: "npm absent de nginx", files: { "/Dockerfile": "FROM nginx:alpine\nRUN command -v npm\n" } },
        { name: "curl hôte invalide", files: { "/Dockerfile": "FROM nginx:alpine\nRUN curl -fsS https://this-host-does-not-exist.invalid\n" } },
        { name: "cp os-release", files: { "/Dockerfile": "FROM node:20-alpine\nRUN cp /etc/os-release /tmp/release && test -s /tmp/release\n" } },
        {
          name: "compose port invalide",
          mode: "compose",
          files: { "/docker-compose.yml": "services:\n  app:\n    image: nginx:alpine\n    ports:\n      - abc\n" },
        },
        {
          name: "compose condition inconnue",
          mode: "compose",
          files: {
            "/docker-compose.yml":
              "services:\n  app:\n    image: nginx:alpine\n    depends_on:\n      redis:\n        condition: nope\n  redis:\n    image: redis:7-alpine\n",
          },
        },
        {
          name: "compose memoire illisible",
          mode: "compose",
          files: { "/docker-compose.yml": "services:\n  app:\n    image: nginx:alpine\n    mem_limit: lots\n" },
        },
        {
          name: "compose healthy sans healthcheck",
          mode: "compose",
          files: {
            "/docker-compose.yml":
              "services:\n  app:\n    image: nginx:alpine\n    depends_on:\n      redis:\n        condition: service_healthy\n  redis:\n    image: redis:7-alpine\n",
          },
        },
      ];
      const mismatches: string[] = [];
      for (const item of cases) {
        const mode = item.mode ?? "image";
        const expected = lintDockerProject(item.files, mode).ok;
        const dir = materialize(item.files);
        const real = runDocker(dir, mode);
        rmSync(dir, { recursive: true, force: true });
        if (real.ok !== expected) {
          const tail = real.output.trim().split("\n").slice(-8).join("\n");
          mismatches.push(`${item.name}: navigateur=${expected} docker=${real.ok}\n${tail}`);
        }
      }
      expect(mismatches, mismatches.join("\n\n")).toEqual([]);
    },
    20 * 60 * 1000,
  );
});
