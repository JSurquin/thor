import { describe, expect, it } from "vitest";
import {
  dockerBuildMode,
  lintDockerProject,
} from "./docker-build";
import {
  getExerciseById,
  getExerciseInitialFiles,
  isExerciseValid,
  validateExercise,
} from "./exercises";
import { resolveExerciseRuntime } from "./lab-runtime";

const IDS = [
  "docker-from-alpine",
  "docker-expose-port",
  "docker-workdir-custom",
  "docker-env-node-env",
  "docker-cmd-node",
  "docker-run-npm-ci",
  "docker-user-nonroot",
  "docker-healthcheck",
  "docker-multistage",
  "docker-label-maintainer",
  "docker-arg-version",
  "docker-entrypoint",
  "docker-compose-port-8080",
  "docker-compose-volume",
  "docker-compose-env-file",
  "docker-compose-depends-on",
  "docker-compose-network",
  "docker-compose-restart",
  "docker-compose-redis",
  "dockerignore-env",
  "docker-copy-package-first",
  "docker-stop-signal",
  "docker-compose-healthcheck",
  "docker-compose-profiles",
  "docker-compose-build-args",
] as const;

/** Correction telle qu'un élève la ferait en suivant l'énoncé, pas un simple ajout du mot-clé. */
function solveLikeStudent(id: string, files: Record<string, string>): Record<string, string> {
  const dockerfile = files["/Dockerfile"] ?? "";
  const compose = files["/docker-compose.yml"] ?? "";
  const ignore = files["/.dockerignore"] ?? "";
  const patch = (path: string, content: string) => ({ ...files, [path]: content });

  switch (id) {
    case "docker-from-alpine":
      return patch("/Dockerfile", dockerfile.replace(/FROM\s+\S+/, "FROM nginx:alpine"));
    case "docker-expose-port":
      return patch("/Dockerfile", dockerfile.replace("EXPOSE 3000", "EXPOSE 3000\nEXPOSE 8080"));
    case "docker-workdir-custom":
      return patch("/Dockerfile", dockerfile.replace("WORKDIR /app", "WORKDIR /srv"));
    case "docker-env-node-env":
      return patch("/Dockerfile", dockerfile.replace("WORKDIR /app", "ENV NODE_ENV=production\nWORKDIR /app"));
    case "docker-cmd-node":
      return patch("/Dockerfile", dockerfile.replace('CMD ["npm", "start"]', 'CMD ["node", "index.js"]'));
    case "docker-run-npm-ci":
      return patch("/Dockerfile", dockerfile.replace("RUN npm install", "RUN npm ci"));
    case "docker-user-nonroot":
      return patch("/Dockerfile", dockerfile.replace('CMD ["npm", "start"]', 'USER node\nCMD ["npm", "start"]'));
    case "docker-healthcheck":
      return patch(
        "/Dockerfile",
        `${dockerfile.trimEnd()}\nHEALTHCHECK CMD curl -f http://localhost:3000/ || exit 1\n`,
      );
    case "docker-multistage":
      return patch("/Dockerfile", dockerfile.replace("FROM node:20-alpine", "FROM node:20-alpine AS builder"));
    case "docker-label-maintainer":
      return patch(
        "/Dockerfile",
        dockerfile.replace("FROM node:20-alpine", 'FROM node:20-alpine\nLABEL maintainer="formation@example.com"'),
      );
    case "docker-arg-version":
      return patch(
        "/Dockerfile",
        dockerfile.replace("FROM node:20-alpine", "ARG NODE_VERSION=20\nFROM node:${NODE_VERSION}-alpine"),
      );
    case "docker-entrypoint":
      return patch("/Dockerfile", `${dockerfile.trimEnd()}\nENTRYPOINT ["docker-entrypoint.sh"]\n`);
    case "docker-compose-port-8080":
      return patch("/docker-compose.yml", compose.replace('"3000:3000"', '"8080:8080"'));
    case "docker-compose-volume":
      return patch(
        "/docker-compose.yml",
        `${compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          "    environment:\n      - NODE_ENV=production\n    volumes:\n      - app-data:/app/data\n",
        )}volumes:\n  app-data:\n`,
      );
    case "docker-compose-env-file":
      return patch(
        "/docker-compose.yml",
        compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          "    environment:\n      - NODE_ENV=production\n    env_file: .env\n",
        ),
      );
    case "docker-compose-depends-on":
      return patch(
        "/docker-compose.yml",
        `${compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          "    environment:\n      - NODE_ENV=production\n    depends_on:\n      - db\n",
        )}  db:\n    image: postgres:16-alpine\n`,
      );
    case "docker-compose-network":
      return patch(
        "/docker-compose.yml",
        `${compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          "    environment:\n      - NODE_ENV=production\n    networks:\n      - frontend\n",
        )}networks:\n  frontend:\n`,
      );
    case "docker-compose-restart":
      return patch(
        "/docker-compose.yml",
        compose.replace("  app:\n    build: .\n", "  app:\n    build: .\n    restart: unless-stopped\n"),
      );
    case "docker-compose-redis":
      return patch("/docker-compose.yml", `${compose}  redis:\n    image: redis:7-alpine\n`);
    case "dockerignore-env":
      return patch("/.dockerignore", `${ignore.trimEnd()}\n.env\n`);
    case "docker-copy-package-first":
      return patch(
        "/Dockerfile",
        dockerfile.replace("COPY . .\nRUN npm ci --omit=dev\n", "COPY package*.json ./\nRUN npm ci --omit=dev\n\nCOPY . .\n"),
      );
    case "docker-stop-signal":
      return patch("/Dockerfile", `${dockerfile.trimEnd()}\nSTOPSIGNAL SIGTERM\n`);
    case "docker-compose-healthcheck":
      return patch(
        "/docker-compose.yml",
        compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          '    environment:\n      - NODE_ENV=production\n    healthcheck:\n      test: ["CMD", "curl", "-f", "http://localhost:3000/"]\n      interval: 30s\n      retries: 3\n',
        ),
      );
    case "docker-compose-profiles":
      return patch(
        "/docker-compose.yml",
        `${compose}  debug:\n    image: node:20-alpine\n    profiles: ["debug"]\n`,
      );
    case "docker-compose-build-args":
      return patch(
        "/docker-compose.yml",
        compose.replace(
          "    build: .\n",
          '    build:\n      context: .\n      args:\n        NODE_VERSION: "20"\n',
        ),
      );
    default:
      throw new Error(id);
  }
}

describe("parcours élève sur les 25 exercices docker", () => {
  it("départ jouable, correction conforme à l'énoncé, dix fois de suite", () => {
    const failures: string[] = [];
    for (let round = 1; round <= 10; round++) {
      for (const id of IDS) {
        const where = `${id} round ${round}`;
        const exercise = getExerciseById(id);
        if (!exercise) {
          failures.push(`${where}: exercice introuvable`);
          continue;
        }
        if (resolveExerciseRuntime(exercise).effectiveKind !== "simulated") {
          failures.push(`${where}: runtime ${resolveExerciseRuntime(exercise).effectiveKind}`);
        }
        const initial = getExerciseInitialFiles(exercise);
        const mode = dockerBuildMode(exercise);
        const initialBuild = lintDockerProject(initial, mode);
        if (!initialBuild.ok) failures.push(`${where} départ: ${initialBuild.error}`);
        if (isExerciseValid(validateExercise(exercise, initial))) {
          failures.push(`${where}: le fichier de départ est déjà accepté`);
        }
        const solved = solveLikeStudent(id, initial);
        const solvedBuild = lintDockerProject(solved, mode);
        if (!solvedBuild.ok) {
          failures.push(`${where} corrigé: ${solvedBuild.error}`);
        }
        const results = validateExercise(exercise, solved);
        if (!isExerciseValid(results)) {
          failures.push(`${where} critères: ${results.filter((result) => !result.ok).map((result) => result.message).join(" | ")}`);
        }
        if (!solvedBuild.lines[0]?.text.startsWith("etudiant@thor:/lab$ ")) {
          failures.push(`${where}: le journal ne commence pas par l'invite`);
        }
      }
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("accepte les autres écritures qu'un élève peut copier depuis la doc", () => {
    const base = getExerciseInitialFiles(getExerciseById("docker-from-alpine")!);
    const cases: { name: string; files: Record<string, string>; mode: "image" | "compose" }[] = [
      {
        name: "multi-stage avec COPY --from",
        mode: "image",
        files: {
          ...base,
          "/Dockerfile": `FROM node:20-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN npm run build
FROM nginx:alpine
COPY --from=builder /app/index.js /usr/share/nginx/html/index.js
EXPOSE 80
`,
        },
      },
      {
        name: "HEALTHCHECK avec intervalle",
        mode: "image",
        files: {
          ...base,
          "/Dockerfile": `${base["/Dockerfile"]!.trimEnd()}\nHEALTHCHECK --interval=30s CMD wget -qO- http://localhost:3000/ || exit 1\n`,
        },
      },
      {
        name: "EXPOSE 8080/tcp",
        mode: "image",
        files: {
          ...base,
          "/Dockerfile": base["/Dockerfile"]!.replace("EXPOSE 3000", "EXPOSE 8080/tcp"),
        },
      },
      {
        name: "depends_on forme longue",
        mode: "compose",
        files: {
          ...base,
          "/docker-compose.yml": `${base["/docker-compose.yml"]!.trimEnd()}\n    depends_on:\n      db:\n        condition: service_started\n  db:\n    image: postgres:16-alpine\n`,
        },
      },
      {
        name: "env_file en liste",
        mode: "compose",
        files: {
          ...base,
          "/docker-compose.yml": `${base["/docker-compose.yml"]!.trimEnd()}\n    env_file:\n      - .env\n`,
        },
      },
      {
        name: "build args en liste",
        mode: "compose",
        files: {
          ...base,
          "/docker-compose.yml": base["/docker-compose.yml"]!.replace(
            "    build: .\n",
            "    build:\n      context: .\n      args:\n        - NODE_VERSION=20\n",
          ),
        },
      },
    ];
    const failures = cases.flatMap((item) => {
      const report = lintDockerProject(item.files, item.mode);
      return report.ok ? [] : [`${item.name}: ${report.error}`];
    });
    expect(failures, failures.join("\n")).toEqual([]);
  });
});
