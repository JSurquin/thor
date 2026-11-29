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

import { DOCKER_EXERCISE_IDS, solveLikeStudent } from "./docker-student-solutions";

describe("parcours élève sur les 25 exercices docker", () => {
  it("départ jouable, correction conforme à l'énoncé, dix fois de suite", () => {
    const failures: string[] = [];
    for (let round = 1; round <= 10; round++) {
      for (const id of DOCKER_EXERCISE_IDS) {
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
