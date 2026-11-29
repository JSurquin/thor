import type {
  Exercise,
  ExerciseValidation,
  ExerciseValidationContains,
  ExerciseValidationMatches,
  ExerciseValidationNotContains,
} from "./types";
import type { ValidationMessages } from "./i18n";
import { getValidationMessages, DEFAULT_LOCALE, type Locale } from "./i18n";
import baseData from "@/data/exercises.json";
import dockerData from "@/data/exercises-docker.json";
import kubernetesData from "@/data/exercises-kubernetes.json";
import suzRancherData from "@/data/exercises-suz-rancher.json";
import { TEMPLATES, type TemplateId } from "./templates";
import { BASH_TERMINAL_SHELL_JS } from "./bash-exercise-assets";
import { dockerBuildMode, exerciseChecksDockerBuild, lintDockerProject } from "./docker-build";
import { exerciseChecksKubectlApply, lintKubectlApply } from "./kubectl-apply";
import {
  resolveExerciseRuntime,
  exerciseUsesTerminalPreview,
  type ResolvedExerciseRuntime,
} from "./lab-runtime";

const data = [...baseData, ...dockerData, ...kubernetesData, ...suzRancherData];

export type { Exercise, ExerciseValidation };
export type { ResolvedExerciseRuntime };
export { resolveExerciseRuntime, exerciseUsesTerminalPreview };

const BASH_EXERCISE_FILE_OVERRIDES: Record<string, Record<string, string>> = {
  "bash-terminal-decouverte": {
    "/shell.js": BASH_TERMINAL_SHELL_JS,
  },
};

export function getExercises(): Exercise[] {
  return (data as Exercise[]).slice().sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
}

export function getExerciseById(id: string): Exercise | undefined {
  return getExercises().find((e) => e.id === id);
}

/** Retourne les fichiers initiaux pour un exercice (template + overrides initialFiles). */
export function getExerciseInitialFiles(exercise: Exercise): Record<string, string> {
  const templateId = exercise.templateId as TemplateId;
  const template = TEMPLATES[templateId];
  const base = template && exercise.initialFilesMode !== "replace"
    ? { ...template.files }
    : {};
  if (exercise.initialFiles) {
    for (const [path, content] of Object.entries(exercise.initialFiles)) {
      const key = path.startsWith("/") ? path : `/${path}`;
      base[key] = content;
    }
  }
  const assetOverrides = BASH_EXERCISE_FILE_OVERRIDES[exercise.id];
  if (assetOverrides) {
    for (const [path, content] of Object.entries(assetOverrides)) {
      base[path] = content;
    }
  }
  return base;
}

/** Fusionne un brouillon ou un partage avec les fichiers initiaux (évite un éditeur vide). */
export function mergeExerciseFilesWithSeed(
  exercise: Exercise,
  seedFiles: Record<string, string> | null | undefined
): Record<string, string> {
  const base = getExerciseInitialFiles(exercise);
  if (!seedFiles) return base;
  return { ...base, ...seedFiles };
}

export function resolveExerciseSelectedFile(
  exercise: Exercise,
  files: Record<string, string>,
  preferred?: string
): string {
  const paths = Object.keys(files);
  if (preferred) {
    for (const key of [preferred, preferred.startsWith("/") ? preferred.slice(1) : `/${preferred}`]) {
      if (paths.includes(key)) return key;
    }
  }
  const entry = getExerciseEntryFile(exercise);
  if (paths.includes(entry)) return entry;
  return paths[0] ?? entry;
}

export function getExerciseEntryFile(exercise: Exercise): string {
  const files = getExerciseInitialFiles(exercise);
  const paths = Object.keys(files).sort();
  const template = TEMPLATES[exercise.templateId as TemplateId];
  const templateEntry = template?.entryFile ?? "/App.js";

  const resolvePrefer = (raw: string | undefined): string | null => {
    if (!raw) return null;
    for (const key of [raw, raw.startsWith("/") ? raw.slice(1) : `/${raw}`]) {
      if (Object.prototype.hasOwnProperty.call(files, key)) return key;
    }
    return null;
  };

  return (
    resolvePrefer(exercise.entryFile) ??
    resolvePrefer(templateEntry) ??
    paths[0] ??
    templateEntry
  );
}

/** Contenu d’un fichier pour la validation (clé avec ou sans `/` initial). */
export function getExerciseFileContent(
  files: Record<string, string>,
  ruleFile: string
): string {
  const withSlash = ruleFile.startsWith("/") ? ruleFile : `/${ruleFile}`;
  const noSlash = withSlash.replace(/^\//, "");
  if (Object.prototype.hasOwnProperty.call(files, ruleFile))
    return files[ruleFile] ?? "";
  if (Object.prototype.hasOwnProperty.call(files, withSlash))
    return files[withSlash] ?? "";
  if (Object.prototype.hasOwnProperty.call(files, noSlash))
    return files[noSlash] ?? "";
  return "";
}

export type ValidationResult =
  | { ok: true; message?: string }
  | { ok: false; message: string };

/** Validation mock in-memory : contains / not_contains / matches (regex). */
export function validateExercise(
  exercise: Exercise,
  files: Record<string, string>,
  locale: Locale = DEFAULT_LOCALE
): ValidationResult[] {
  const msg = getValidationMessages(locale);
  return validateExerciseWithMessages(exercise, files, msg);
}

export function validateExerciseWithMessages(
  exercise: Exercise,
  files: Record<string, string>,
  msg: ValidationMessages
): ValidationResult[] {
  const results: ValidationResult[] = [];
  if (exerciseChecksDockerBuild(exercise)) {
    const report = lintDockerProject(files, dockerBuildMode(exercise));
    results.push(
      report.ok
        ? { ok: true, message: msg.dockerBuildOk }
        : { ok: false, message: report.error ?? msg.dockerBuildOk }
    );
  }
  if (exerciseChecksKubectlApply(exercise)) {
    const report = lintKubectlApply(files);
    results.push(
      report.ok
        ? { ok: true, message: msg.kubectlApplyOk }
        : { ok: false, message: report.error ?? msg.kubectlApplyOk }
    );
  }
  for (const rule of exercise.validation) {
    const content = getExerciseFileContent(files, rule.file);
    if (rule.type === "contains") {
      const r = rule as ExerciseValidationContains;
      const ok = content.includes(r.substring);
      results.push(
        ok
          ? { ok: true, message: r.successMessage ?? msg.criterionOk }
          : {
              ok: false,
              message: msg.missingSubstring(r.substring, r.file),
            }
      );
    } else if (rule.type === "not_contains") {
      const r = rule as ExerciseValidationNotContains;
      const ok = !content.includes(r.substring);
      results.push(
        ok
          ? { ok: true, message: msg.criterionOk }
          : {
              ok: false,
              message:
                r.failMessage ?? msg.mustNotContain(r.substring, r.file),
            }
      );
    } else if (rule.type === "matches") {
      const r = rule as ExerciseValidationMatches;
      let re: RegExp;
      try {
        re = new RegExp(r.pattern, r.flags ?? "");
      } catch {
        results.push({
          ok: false,
          message: msg.invalidRegex(r.file),
        });
        continue;
      }
      const ok = re.test(content);
      results.push(
        ok
          ? { ok: true, message: r.successMessage ?? msg.expressionOk }
          : {
              ok: false,
              message: r.failMessage ?? msg.patternMismatch(r.file),
            }
      );
    }
  }
  return results;
}

export function isExerciseValid(results: ValidationResult[]): boolean {
  return results.every((r) => r.ok);
}
