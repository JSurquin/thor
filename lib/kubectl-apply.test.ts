import { describe, expect, it } from "vitest";
import { getExerciseById, getExerciseInitialFiles } from "./exercises";
import { lintKubectlApply } from "./kubectl-apply";

const template = getExerciseInitialFiles(getExerciseById("k8s-replicas-3")!);

describe("kubectl apply", () => {
  it("accepte le manifeste de départ", () => {
    const report = lintKubectlApply(template);
    expect(report.ok, report.error).toBe(true);
    expect(report.lines.map((line) => line.text).join("\n")).toContain("deployment.apps/app created");
    expect(report.lines.map((line) => line.text).join("\n")).toContain("service/app created");
  });

  it("refuse les erreurs qu'un élève tape souvent", () => {
    const expectOk = (deployment: string, ok: boolean) => {
      const report = lintKubectlApply({ ...template, "/deployment.yaml": deployment });
      expect(report.ok, report.error).toBe(ok);
    };
    expectOk("apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\nspec:\n  replicas: trois\n", false);
    expectOk(template["/deployment.yaml"]!.replace("app: app\n    spec:", "app: autre\n    spec:"), false);
    expectOk(template["/deployment.yaml"]!.replace("          image: app:latest\n", ""), false);
    expectOk("apiVersion: v1\nkind: Deployement\nmetadata:\n  name: app\n", false);
    expectOk("apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\n  namespace: absent\nspec:\n  replicas: 1\n  selector:\n    matchLabels:\n      app: app\n  template:\n    metadata:\n      labels:\n        app: app\n    spec:\n      containers:\n        - name: app\n          image: app:latest\n", false);
    expectOk(`apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\nspec:\n\treplicas: 1\n`, false);
  });

  it("refuse un NodePort hors plage et un ConfigMap non textuel", () => {
    const service = lintKubectlApply({
      ...template,
      "/service.yaml": template["/service.yaml"]!.replace("type: LoadBalancer", "type: ClusterIP").replace("targetPort: 3000\n", "targetPort: 3000\n      nodePort: 80\n"),
    });
    expect(service.ok).toBe(false);
    const config = lintKubectlApply({
      ...template,
      "/configmap.yaml": "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: app-config\ndata:\n  APP_ENV: 1\n",
    });
    expect(config.ok, config.error).toBe(false);
  });

  it("refuse un Job sans restartPolicy et un runAsNonRoot qui n'est pas un booléen", () => {
    const job = lintKubectlApply({
      "/job.yaml": "apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: app-job\nspec:\n  template:\n    spec:\n      containers:\n        - name: job\n          image: busybox\n",
    });
    expect(job.ok, job.error).toBe(false);
    const root = lintKubectlApply({
      ...template,
      "/deployment.yaml": template["/deployment.yaml"]!.replace(
        "spec:\n      containers:\n",
        "spec:\n      securityContext:\n        runAsNonRoot: \"yes\"\n      containers:\n",
      ),
    });
    expect(root.ok, root.error).toBe(false);
  });
});
