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
});
