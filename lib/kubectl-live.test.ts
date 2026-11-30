import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getExerciseById, getExerciseInitialFiles } from "./exercises";
import { K8S_EXERCISE_IDS, solveLikeStudent } from "./k8s-student-solutions";
import { lintKubectlApply } from "./kubectl-apply";

const enabled = process.env.KUBECTL_LIVE === "1";

describe.skipIf(!enabled)("kubectl apply réel via kind", () => {
  it("le départ, la correction et les manifestes kind/RKE2 collent au cluster", () => {
    const cases: { name: string; files: Record<string, string> }[] = [];
    for (const id of K8S_EXERCISE_IDS) {
      const exercise = getExerciseById(id)!;
      const initial = getExerciseInitialFiles(exercise);
      cases.push({ name: `${id} départ`, files: initial });
      cases.push({ name: `${id} corrigé`, files: solveLikeStudent(id, initial) });
    }
    const project = getExerciseInitialFiles(getExerciseById("suz-rancher-projet-final")!);
    cases.push({
      name: "projet final",
      files: Object.fromEntries(Object.entries(project).filter(([path]) => path.startsWith("/lab/k8s/"))),
    });
    cases.push({
      name: "kind nginx",
      files: {
        "/nginx-deploy.yaml": `apiVersion: apps/v1
kind: Deployment
metadata:
  name: nginx-app
spec:
  replicas: 2
  selector:
    matchLabels:
      app: nginx-app
  template:
    metadata:
      labels:
        app: nginx-app
    spec:
      containers:
        - name: nginx
          image: nginx:1.29-alpine
          ports:
            - containerPort: 80
`,
        "/nginx-svc.yaml": `apiVersion: v1
kind: Service
metadata:
  name: nginx-app
spec:
  selector:
    app: nginx-app
  ports:
    - port: 80
      targetPort: 80
  type: ClusterIP
`,
      },
    });
    cases.push({
      name: "tag inconnu",
      files: { "/deployment.yaml": "apiVersion: apps/v1\nkind: Deployement\nmetadata:\n  name: app\n" },
    });
    cases.push({
      name: "replicas illisibles",
      files: { "/deployment.yaml": "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\nspec:\n  replicas: trois\n  selector:\n    matchLabels:\n      app: app\n  template:\n    metadata:\n      labels:\n        app: app\n    spec:\n      containers:\n        - name: app\n          image: app:latest\n" },
    });
    cases.push({
      name: "selecteur different",
      files: { "/deployment.yaml": "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\nspec:\n  replicas: 1\n  selector:\n    matchLabels:\n      app: app\n  template:\n    metadata:\n      labels:\n        app: autre\n    spec:\n      containers:\n        - name: app\n          image: app:latest\n" },
    });
    cases.push({
      name: "image absente",
      files: { "/deployment.yaml": "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\nspec:\n  replicas: 1\n  selector:\n    matchLabels:\n      app: app\n  template:\n    metadata:\n      labels:\n        app: app\n    spec:\n      containers:\n        - name: app\n" },
    });
    cases.push({
      name: "nodeport sur clusterip",
      files: { "/service.yaml": "apiVersion: v1\nkind: Service\nmetadata:\n  name: app\nspec:\n  selector:\n    app: app\n  ports:\n    - port: 80\n      targetPort: 80\n      nodePort: 30080\n  type: ClusterIP\n" },
    });
    cases.push({
      name: "configmap numerique",
      files: { "/configmap.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\ndata:\n  APP_ENV: 1\n" },
    });
    cases.push({
      name: "job sans restartPolicy",
      files: {
        "/job.yaml":
          "apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: app-job\nspec:\n  template:\n    spec:\n      containers:\n        - name: job\n          image: busybox\n          command: [\"echo\", \"todo\"]\n",
      },
    });
    cases.push({
      name: "namespace absent",
      files: {
        "/deployment.yaml": `apiVersion: apps/v1
kind: Deployment
metadata:
  name: app
  namespace: absent
spec:
  replicas: 1
  selector:
    matchLabels:
      app: app
  template:
    metadata:
      labels:
        app: app
    spec:
      containers:
        - name: app
          image: app:latest
`,
      },
    });

    const mismatches: string[] = [];
    for (const item of cases) {
      const expected = lintKubectlApply(item.files).ok;
      const dir = mkdtempSync(join(tmpdir(), "thor-kubectl-"));
      for (const [path, content] of Object.entries(item.files)) {
        if (!path.endsWith(".yaml") && !path.endsWith(".yml")) continue;
        writeFileSync(join(dir, path.split("/").pop()!), content);
      }
      let real = false;
      let output = "";
      try {
        output = execFileSync("kubectl", ["apply", "-f", dir], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        real = true;
      } catch (error) {
        const failed = error as { stdout?: string; stderr?: string };
        output = `${failed.stdout ?? ""}\n${failed.stderr ?? ""}`;
        real = false;
      } finally {
        try {
          execFileSync("kubectl", ["delete", "-f", dir, "--ignore-not-found", "--wait=true", "--timeout=60s"], { stdio: "ignore" });
        } catch {
          // Le nettoyage ne change pas le résultat du apply.
        }
      }
      rmSync(dir, { recursive: true, force: true });
      if (real !== expected) mismatches.push(`${item.name}: navigateur=${expected} kubectl=${real}\n${output.trim().split("\n").slice(-8).join("\n")}`);
    }
    expect(mismatches, mismatches.join("\n\n")).toEqual([]);
  }, 20 * 60 * 1000);
});
