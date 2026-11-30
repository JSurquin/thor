import { describe, expect, it } from "vitest";
import { TEMPLATES } from "./templates";
import { getExerciseById, getExerciseInitialFiles, isExerciseValid, validateExercise } from "./exercises";
import { dockerBuildMode, lintDockerProject } from "./docker-build";

const context = {
  "/package.json": `{
  "name": "thor-lab",
  "version": "1.0.0",
  "scripts": { "start": "node index.js", "build": "node -e \\"process.stdout.write('build ok')\\"" }
}
`,
  "/package-lock.json": `{ "name": "thor-lab", "lockfileVersion": 3, "packages": { "": { "name": "thor-lab", "version": "1.0.0" } } }\n`,
  "/index.js": "console.log('ok');\n",
  "/.env": "NODE_ENV=production\n",
};

function textOf(report: { lines: { text: string }[] }) {
  return report.lines.map((line) => line.text).join("\n");
}

describe("lintDockerProject image", () => {
  it("rejoue un build BuildKit réussi pour le Dockerfile de départ", () => {
    const report = lintDockerProject(
      { ...context, "/Dockerfile": TEMPLATES.docker.files["/Dockerfile"] ?? "", "/.dockerignore": TEMPLATES.docker.files["/.dockerignore"] ?? "" },
      "image"
    );
    expect(report.ok, report.error).toBe(true);
    const log = textOf(report);
    expect(log).toContain("etudiant@thor:/lab$ docker build -t thor-lab:latest .");
    expect(log).toContain('#0 building with "default" instance using docker driver');
    expect(log).toContain("load metadata for docker.io/library/node:20-alpine");
    expect(log).toContain("RUN npm ci --omit=dev");
    expect(log).toContain("naming to docker.io/library/thor-lab:latest done");
  });

  it("affiche le cadre d'erreur BuildKit pour une instruction inconnue", () => {
    const report = lintDockerProject(
      {
        ...context,
        "/Dockerfile": "FROM node:20-alpine\n\nWORKDIR /app\n\nRUNN npm ci\n",
      },
      "image"
    );
    expect(report.ok).toBe(false);
    expect(report.error).toContain("unknown instruction: RUNN");
    expect(textOf(report)).toContain(">>> RUNN npm ci");
    expect(textOf(report)).toContain("ERROR: failed to solve:");
  });

  it("refuse npm sur nginx:alpine, comme le démon", () => {
    const report = lintDockerProject(
      {
        ...context,
        "/Dockerfile": "FROM nginx:alpine\nCOPY package*.json ./\nRUN npm ci --omit=dev\n",
      },
      "image",
    );
    expect(report.ok).toBe(false);
    expect(textOf(report)).toContain("/bin/sh: npm: not found");
    expect(report.error).toContain("exit code: 127");
  });

  it("échoue comme Docker si COPY ne trouve pas la source", () => {
    const report = lintDockerProject(
      {
        ...context,
        "/Dockerfile": "FROM nginx:alpine\nCOPY missing.txt /usr/share/nginx/html/\n",
      },
      "image"
    );
    expect(report.ok).toBe(false);
    expect(report.error).toContain('"/missing.txt": not found');
  });

  it("colle au démon sur les erreurs courantes", () => {
    const expectOk = (dockerfile: string, ok: boolean) => {
      const report = lintDockerProject({ ...context, "/Dockerfile": dockerfile }, "image");
      expect(report.ok, report.error).toBe(ok);
    };
    expectOk("FROM node:20-alpine\nRUN npm ci\n", false);
    expectOk("FROM node:20-alpine\nRUN curl -I https://example.com\n", false);
    expectOk("FROM node:20-alpine\nRUN false\n", false);
    expectOk("FROM node:20-alpine\nRUN false; echo ok\n", true);
    expectOk("FROM node:20-alpine\nRUN echo ok && false\n", false);
    expectOk("FROM node:20-alpine\nRUN false || echo ok\n", true);
    expectOk("FROM node:20-alpne\n", false);
    expectOk("FROM nginx:alpine\nEXPOSE 80\n", true);
    expectOk("FROM node:20-alpine\nRUN exit 1\n", false);
    expectOk("FROM node:20-alpine\nRUN apk add --no-cache not-a-real-package-xyz\n", false);
    expectOk("FROM scratch\nRUN echo ok\n", false);
    expectOk("FROM node:20-alpine\nRUN node -e \"process.exit(2)\"\n", false);
    expectOk("FROM node:20-alpine\nWORKDIR /app\nCOPY package.json ./\nRUN test -f package.json\n", true);
    expectOk("FROM node:20-alpine\nRUN ls /no/such\n", false);
    expectOk("FROM node:20-alpine\nRUN cat /etc/os-release\n", true);
    expectOk("FROM node:20-alpine\nRUN test -f /bin/sh && mkdir /tmp/lab && test -d /tmp/lab\n", true);
    expectOk("FROM nginx:alpine\nRUN curl -fsS https://this-host-does-not-exist.invalid\n", false);
  });

  it("refuse npm ci sans package-lock.json dans le contexte", () => {
    const report = lintDockerProject(
      {
        "/package.json": context["/package.json"],
        "/Dockerfile": "FROM node:20-alpine\nWORKDIR /app\nCOPY package.json ./\nRUN npm ci\n",
      },
      "image"
    );
    expect(report.ok).toBe(false);
    expect(textOf(report)).toContain("package-lock.json");
    expect(textOf(report)).toContain("exit code: 1");
  });
});

describe("lintDockerProject compose", () => {
  it("build le service app du compose de départ", () => {
    const report = lintDockerProject(
      {
        ...context,
        "/Dockerfile": TEMPLATES.docker.files["/Dockerfile"] ?? "",
        "/.dockerignore": TEMPLATES.docker.files["/.dockerignore"] ?? "",
        "/docker-compose.yml": TEMPLATES.docker.files["/docker-compose.yml"] ?? "",
      },
      "compose"
    );
    expect(report.ok, report.error).toBe(true);
    const log = textOf(report);
    expect(log).toContain("etudiant@thor:/lab$ docker compose build");
    expect(log).toContain("the attribute `version` is obsolete");
    expect(log).toContain("naming to docker.io/library/lab-app:latest");
  });

  it("refuse un tab comme le parseur YAML de Compose", () => {
    const report = lintDockerProject(
      {
        "/docker-compose.yml": "services:\n\tapp:\n\t\timage: nginx:alpine\n",
      },
      "compose"
    );
    expect(report.ok).toBe(false);
    expect(report.error).toContain("tab character");
  });

  it("rejoue le cadre Dockerfile quand Compose échoue à résoudre l'image", () => {
    const report = lintDockerProject(
      {
        ...context,
        "/Dockerfile": "FROM node:20-alpine\nFOOBAR 1\n",
        "/docker-compose.yml": "services:\n  app:\n    build: .\n",
      },
      "compose"
    );
    const log = textOf(report);
    expect(report.ok).toBe(false);
    expect(log).toContain("unknown instruction: FOOBAR");
    expect(log).toContain(">>>");
    expect(log).not.toContain("FINISHED");
  });

  it("refuse un depends_on vers un service absent", () => {
    const report = lintDockerProject(
      {
        ...context,
        "/Dockerfile": "FROM node:20-alpine\nWORKDIR /app\n",
        "/docker-compose.yml": "services:\n  app:\n    image: node:20-alpine\n    depends_on:\n      - db\n",
      },
      "compose"
    );
    expect(report.ok).toBe(false);
    expect(report.error).toContain('undefined service "db"');
  });

  it("accepte depends_on quand le service existe", () => {
    const report = lintDockerProject(
      {
        "/docker-compose.yml": "services:\n  app:\n    image: node:20-alpine\n    depends_on:\n      - db\n  db:\n    image: postgres:16-alpine\n",
      },
      "compose"
    );
    expect(report.ok, report.error).toBe(true);
    expect(textOf(report)).toContain("No services to build");
  });

  it("refuse une condition depends_on inconnue et une mémoire illisible", () => {
    const condition = lintDockerProject(
      {
        "/docker-compose.yml":
          "services:\n  app:\n    image: node:20-alpine\n    depends_on:\n      redis:\n        condition: nope\n  redis:\n    image: redis:7-alpine\n",
      },
      "compose",
    );
    expect(condition.ok).toBe(false);
    expect(condition.error).toContain("service_healthy");
    const memory = lintDockerProject(
      { "/docker-compose.yml": "services:\n  app:\n    image: node:20-alpine\n    mem_limit: lots\n" },
      "compose",
    );
    expect(memory.ok).toBe(false);
    expect(memory.error).toContain("invalid size");
    const waiting = lintDockerProject(
      {
        "/docker-compose.yml":
          "services:\n  app:\n    image: node:20-alpine\n    depends_on:\n      redis:\n        condition: service_healthy\n  redis:\n    image: redis:7-alpine\n",
      },
      "compose",
    );
    expect(waiting.ok, waiting.error).toBe(true);
  });

  it("refuse env_file si le fichier n'est pas dans le projet", () => {
    const report = lintDockerProject(
      {
        "/docker-compose.yml": "services:\n  app:\n    image: node:20-alpine\n    env_file: .env\n",
      },
      "compose"
    );
    expect(report.ok).toBe(false);
    expect(report.error).toContain("env file .env not found");
  });
});

describe("exercices docker du catalogue", () => {
  it("fait échouer le fichier de départ et réussir la correction, build compris", () => {
    const ex = getExerciseById("docker-run-npm-ci")!;
    const initial = getExerciseInitialFiles(ex);
    expect(isExerciseValid(validateExercise(ex, initial))).toBe(false);
    const solved = {
      ...initial,
      "/Dockerfile": initial["/Dockerfile"]!.replace("RUN npm install", "RUN npm ci"),
    };
    const results = validateExercise(ex, solved);
    expect(isExerciseValid(results), JSON.stringify(results)).toBe(true);
    expect(results.some((result) => result.ok && result.message?.includes("Build"))).toBe(true);
  });

  it("le fichier de départ de chaque exercice docker/compose build déjà", () => {
    const ids = [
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
    ];
    for (const id of ids) {
      const exercise = getExerciseById(id);
      expect(exercise, id).toBeDefined();
      const report = lintDockerProject(getExerciseInitialFiles(exercise!), dockerBuildMode(exercise!));
      expect(report.ok, `${id}: ${report.error}\n${report.lines.map((line) => line.text).join("\n")}`).toBe(true);
    }
  });

  it("le compose de départ build, et un port 8080 aussi", () => {
    const ex = getExerciseById("docker-compose-port-8080")!;
    const initial = getExerciseInitialFiles(ex);
    expect(lintDockerProject(initial, "compose").ok).toBe(true);
    const solved = {
      ...initial,
      "/docker-compose.yml": initial["/docker-compose.yml"]!.replace('"3000:3000"', '"8080:8080"'),
    };
    expect(isExerciseValid(validateExercise(ex, solved))).toBe(true);
  });
});
