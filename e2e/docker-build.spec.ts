import { test, expect } from "@playwright/test";
import { getMessages } from "@/lib/i18n";
import { getExerciseById, getExerciseInitialFiles } from "@/lib/exercises";
import {
  clickValidate,
  prepareExercisePage,
  selectMonacoFile,
} from "./helpers";

const t = getMessages("fr");

const CASES: {
  id: string;
  file: "Dockerfile" | "docker-compose.yml" | ".dockerignore";
  command: string;
  edit: (source: string) => string;
}[] = [
  {
    id: "docker-from-alpine",
    file: "Dockerfile",
    command: "docker build -t thor-lab:latest .",
    edit: (source) => source.replace(/FROM\s+\S+/, "FROM nginx:alpine"),
  },
  {
    id: "docker-expose-port",
    file: "Dockerfile",
    command: "docker build -t thor-lab:latest .",
    edit: (source) => source.replace("EXPOSE 3000", "EXPOSE 3000\nEXPOSE 8080"),
  },
  {
    id: "docker-run-npm-ci",
    file: "Dockerfile",
    command: "docker build -t thor-lab:latest .",
    edit: (source) => source.replace("RUN npm install", "RUN npm ci"),
  },
  {
    id: "docker-healthcheck",
    file: "Dockerfile",
    command: "docker build -t thor-lab:latest .",
    edit: (source) =>
      `${source.trimEnd()}\nHEALTHCHECK CMD curl -f http://localhost:3000/ || exit 1\n`,
  },
  {
    id: "docker-arg-version",
    file: "Dockerfile",
    command: "docker build -t thor-lab:latest .",
    edit: (source) =>
      source.replace(
        "FROM node:20-alpine",
        "ARG NODE_VERSION=20\nFROM node:${NODE_VERSION}-alpine",
      ),
  },
  {
    id: "docker-copy-package-first",
    file: "Dockerfile",
    command: "docker build -t thor-lab:latest .",
    edit: (source) =>
      source.replace(
        "COPY . .\nRUN npm ci --omit=dev\n",
        "COPY package*.json ./\nRUN npm ci --omit=dev\n\nCOPY . .\n",
      ),
  },
  {
    id: "docker-compose-port-8080",
    file: "docker-compose.yml",
    command: "docker compose build",
    edit: (source) => source.replace('"3000:3000"', '"8080:8080"'),
  },
  {
    id: "docker-compose-env-file",
    file: "docker-compose.yml",
    command: "docker compose build",
    edit: (source) =>
      source.replace(
        "    environment:\n      - NODE_ENV=production\n",
        "    environment:\n      - NODE_ENV=production\n    env_file: .env\n",
      ),
  },
  {
    id: "docker-compose-depends-on",
    file: "docker-compose.yml",
    command: "docker compose build",
    edit: (source) =>
      `${source.replace(
        "    environment:\n      - NODE_ENV=production\n",
        "    environment:\n      - NODE_ENV=production\n    depends_on:\n      - db\n",
      )}  db:\n    image: postgres:16-alpine\n`,
  },
  {
    id: "docker-compose-build-args",
    file: "docker-compose.yml",
    command: "docker compose build",
    edit: (source) =>
      source.replace(
        "    build: .\n",
        '    build:\n      context: .\n      args:\n        NODE_VERSION: "20"\n',
      ),
  },
];

test.describe("parcours élève — builds Docker", () => {
  for (const item of CASES) {
    test(`${item.id} : build, échec du départ, réussite de la correction`, async ({
      page,
    }) => {
      const exercise = getExerciseById(item.id);
      expect(exercise).toBeDefined();
      const criteria = (exercise?.validation.length ?? 0) + 1;
      const initial = getExerciseInitialFiles(exercise!)[ `/${item.file}`];
      expect(initial).toBeTruthy();

      await prepareExercisePage(page, item.id);
      const preview = page.getByTestId("docker-build-preview");
      await expect(preview).toBeVisible();
      await expect(page.getByTestId("remote-lab-start")).toHaveCount(0);
      await expect(preview).toContainText(`etudiant@thor:/lab$ ${item.command}`);

      await page.getByTestId("docker-build-run").click();
      await expect(preview).toContainText("naming to docker.io/library/", {
        timeout: 20_000,
      });
      await expect(preview).not.toContainText("ERROR:");

      await clickValidate(page);
      const panel = page.getByTestId("exercise-correction-panel");
      await expect(panel.getByText(t.exercise.correctionSomeFailed)).toBeVisible({
        timeout: criteria * 900 + 5_000,
      });

      await selectMonacoFile(page, item.file);
      const solved = item.edit(initial!);
      await page.evaluate((content) => {
        const monaco = (window as unknown as { monaco?: { editor: { getEditors: () => { setValue: (value: string) => void; getValue: () => string }[] } } }).monaco;
        const editor = monaco?.editor.getEditors()[0];
        if (!editor) throw new Error("Monaco n'est pas prêt");
        editor.setValue(content);
        if (editor.getValue() !== content) throw new Error("Le fichier n'a pas été remplacé");
      }, solved);

      await clickValidate(page);
      await expect(panel.getByText(t.exercise.correctionAllPassed)).toBeVisible({
        timeout: criteria * 900 + 5_000,
      });
      await expect(preview).toContainText("naming to docker.io/library/", {
        timeout: 20_000,
      });
    });
  }

  test("une instruction inconnue affiche le cadre BuildKit", async ({ page }) => {
    await prepareExercisePage(page, "docker-from-alpine");
    await selectMonacoFile(page, "Dockerfile");
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.insertText("\nFOOBAR 1\n");
    await page.getByTestId("docker-build-run").click();
    const preview = page.getByTestId("docker-build-preview");
    await expect(preview).toContainText(">>>", { timeout: 20_000 });
    await expect(preview).toContainText("unknown instruction: FOOBAR");
    await expect(preview).toContainText("ERROR: failed to solve:");
  });
});
