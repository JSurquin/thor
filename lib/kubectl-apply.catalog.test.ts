import { describe, expect, it } from "vitest";
import { getExerciseById, getExerciseInitialFiles, isExerciseValid, validateExercise } from "./exercises";
import { lintKubectlApply } from "./kubectl-apply";
import { resolveExerciseRuntime } from "./lab-runtime";
import { K8S_EXERCISE_IDS, solveLikeStudent } from "./k8s-student-solutions";

describe("parcours élève sur les exercices Kubernetes", () => {
  it("départ applicable, correction acceptée par l'API", () => {
    const failures: string[] = [];
    expect(K8S_EXERCISE_IDS.length).toBeGreaterThan(20);
    for (const id of K8S_EXERCISE_IDS) {
      const exercise = getExerciseById(id);
      if (!exercise) {
        failures.push(`${id}: introuvable`);
        continue;
      }
      if (resolveExerciseRuntime(exercise).effectiveKind !== "simulated") {
        failures.push(`${id}: runtime ${resolveExerciseRuntime(exercise).effectiveKind}`);
      }
      const initial = getExerciseInitialFiles(exercise);
      const initialApply = lintKubectlApply(initial);
      if (!initialApply.ok) failures.push(`${id} départ: ${initialApply.error}`);
      if (isExerciseValid(validateExercise(exercise, initial))) failures.push(`${id}: le départ est déjà accepté`);
      const solved = solveLikeStudent(id, initial);
      const solvedApply = lintKubectlApply(solved);
      if (!solvedApply.ok) failures.push(`${id} corrigé: ${solvedApply.error}`);
      const results = validateExercise(exercise, solved);
      if (!isExerciseValid(results)) {
        failures.push(`${id} critères: ${results.filter((result) => !result.ok).map((result) => result.message).join(" | ")}`);
      }
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("accepte les manifestes kind et RKE2 du parcours SUSE", () => {
    const kind = lintKubectlApply({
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
    });
    expect(kind.ok, kind.error).toBe(true);

    const rke2 = lintKubectlApply({
      "/00-namespace.yaml": "apiVersion: v1\nkind: Namespace\nmetadata:\n  name: demo\n",
      "/nginx-deploy.yaml": `apiVersion: apps/v1
kind: Deployment
metadata:
  name: nginx-app
  namespace: demo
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
          image: nginx:1.30-alpine
          ports:
            - containerPort: 80
`,
      "/nginx-svc.yaml": `apiVersion: v1
kind: Service
metadata:
  name: nginx-app
  namespace: demo
spec:
  selector:
    app: nginx-app
  ports:
    - port: 80
      targetPort: 80
      nodePort: 30080
  type: NodePort
`,
    });
    expect(rke2.ok, rke2.error).toBe(true);

    const project = getExerciseInitialFiles(getExerciseById("suz-rancher-projet-final")!);
    const manifests = Object.fromEntries(Object.entries(project).filter(([path]) => path.startsWith("/lab/k8s/")));
    const applied = lintKubectlApply(manifests);
    expect(applied.ok, applied.error).toBe(true);
  });
});
