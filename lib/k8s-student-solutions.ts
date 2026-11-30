import { getExercises } from "./exercises";

export const K8S_EXERCISE_IDS = getExercises()
  .filter((exercise) => exercise.id.startsWith("k8s-"))
  .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  .map((exercise) => exercise.id);

export function solveLikeStudent(id: string, files: Record<string, string>): Record<string, string> {
  const next = { ...files };
  const deployment = next["/deployment.yaml"] ?? "";
  const service = next["/service.yaml"] ?? "";
  if (id === "k8s-replicas-3") next["/deployment.yaml"] = deployment.replace("replicas: 2", "replicas: 3");
  if (id === "k8s-image-nginx") next["/deployment.yaml"] = deployment.replace("image: app:latest", "image: nginx:1.25");
  if (id === "k8s-container-port-80") next["/deployment.yaml"] = deployment.replace("containerPort: 3000", "containerPort: 80");
  if (id === "k8s-label-version") {
    next["/deployment.yaml"] = deployment.replace("labels:\n        app: app\n", "labels:\n        app: app\n        version: \"1.0\"\n");
  }
  if (id === "k8s-resources-limits") {
    next["/deployment.yaml"] = deployment.replace(
      "image: app:latest\n",
      "image: app:latest\n          resources:\n            limits:\n              cpu: 200m\n              memory: 256Mi\n",
    );
  }
  if (id === "k8s-liveness-probe") next["/deployment.yaml"] = withProbe(deployment, "livenessProbe");
  if (id === "k8s-readiness-probe") next["/deployment.yaml"] = withProbe(deployment, "readinessProbe");
  if (id === "k8s-service-clusterip") next["/service.yaml"] = service.replace("type: LoadBalancer", "type: ClusterIP");
  if (id === "k8s-service-port-8080") next["/service.yaml"] = service.replace("port: 80", "port: 8080");
  if (id === "k8s-namespace-dev") next["/deployment.yaml"] = deployment.replace("name: app\n", "name: app\n  namespace: dev\n");
  if (id === "k8s-configmap") {
    next["/configmap.yaml"] = `apiVersion: v1
kind: ConfigMap
metadata:
  name: app-config
data:
  APP_ENV: production
`;
  }
  if (id === "k8s-secret-env") next["/deployment.yaml"] = withEnv(deployment, "secretKeyRef", "app-secrets", "password");
  if (id === "k8s-env-configmap") next["/deployment.yaml"] = withEnv(deployment, "configMapKeyRef", "app-config", "APP_ENV");
  if (id === "k8s-ingress-host") next["/ingress.yaml"] = (next["/ingress.yaml"] ?? "").replace("host: example.com", "host: app.example.com");
  if (id === "k8s-hpa") next["/hpa.yaml"] = (next["/hpa.yaml"] ?? "").replace("minReplicas: 1", "minReplicas: 2");
  if (id === "k8s-pvc") next["/pvc.yaml"] = (next["/pvc.yaml"] ?? "").replace("storage: 1Gi", "storage: 5Gi");
  if (id === "k8s-strategy-rolling") {
    next["/deployment.yaml"] = deployment.replace(
      "replicas: 2\n",
      "replicas: 2\n  strategy:\n    type: RollingUpdate\n    rollingUpdate:\n      maxUnavailable: 0\n",
    );
  }
  if (id === "k8s-node-selector") {
    next["/deployment.yaml"] = deployment.replace("spec:\n      containers:\n", "spec:\n      nodeSelector:\n        disktype: ssd\n      containers:\n");
  }
  if (id === "k8s-tolerations") {
    next["/deployment.yaml"] = deployment.replace(
      "spec:\n      containers:\n",
      "spec:\n      tolerations:\n        - key: dedicated\n          operator: Equal\n          effect: NoSchedule\n      containers:\n",
    );
  }
  if (id === "k8s-service-nodeport") {
    next["/service.yaml"] = service
      .replace("targetPort: 3000\n", "targetPort: 3000\n      nodePort: 30080\n")
      .replace("type: LoadBalancer", "type: NodePort");
  }
  if (id === "k8s-requests-resources") {
    next["/deployment.yaml"] = deployment.replace(
      "image: app:latest\n",
      "image: app:latest\n          resources:\n            requests:\n              cpu: 100m\n              memory: 128Mi\n",
    );
  }
  if (id === "k8s-image-pull-policy") {
    next["/deployment.yaml"] = deployment.replace("image: app:latest\n", "image: app:latest\n          imagePullPolicy: IfNotPresent\n");
  }
  if (id === "k8s-service-account") {
    next["/deployment.yaml"] = deployment.replace("spec:\n      containers:\n", "spec:\n      serviceAccountName: app-sa\n      containers:\n");
  }
  if (id === "k8s-affinity") {
    next["/deployment.yaml"] = deployment.replace(
      "spec:\n      containers:\n",
      `spec:
      affinity:
        podAntiAffinity:
          requiredDuringSchedulingIgnoredDuringExecution:
            - labelSelector:
                matchLabels:
                  app: app
              topologyKey: kubernetes.io/hostname
      containers:
`,
    );
  }
  if (id === "k8s-init-container") {
    next["/deployment.yaml"] = deployment.replace(
      "spec:\n      containers:\n",
      "spec:\n      initContainers:\n        - name: init\n          image: busybox\n          command: [\"echo\", \"init done\"]\n      containers:\n",
    );
  }
  if (id === "k8s-selector-web") {
    next["/deployment.yaml"] = deployment.replaceAll("app: app", "app: web");
  }
  if (id === "k8s-secret-stringdata") {
    next["/secret.yaml"] = `apiVersion: v1
kind: Secret
metadata:
  name: app-secrets
type: Opaque
stringData:
  password: exemple-formation
`;
  }
  if (id === "k8s-run-as-nonroot") {
    next["/deployment.yaml"] = deployment.replace(
      "spec:\n      containers:\n",
      "spec:\n      securityContext:\n        runAsNonRoot: true\n      containers:\n",
    );
  }
  if (id === "k8s-startup-probe") {
    next["/deployment.yaml"] = withProbe(deployment, "startupProbe");
  }
  if (id === "k8s-network-policy") {
    next["/networkpolicy.yaml"] = `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: app-net
spec:
  podSelector:
    matchLabels:
      app: app
  policyTypes:
    - Ingress
  ingress:
    - ports:
        - protocol: TCP
          port: 80
`;
  }
  if (id === "k8s-job-echo") {
    next["/job.yaml"] = (next["/job.yaml"] ?? "").replace("todo", "travail termine");
  }
  return next;
}

function withProbe(deployment: string, name: string): string {
  return deployment.replace(
    "image: app:latest\n",
    `image: app:latest\n          ${name}:\n            httpGet:\n              path: /\n              port: 3000\n`,
  );
}

function withEnv(deployment: string, ref: string, source: string, key: string): string {
  const variable = ref === "secretKeyRef" ? "DB_PASSWORD" : "APP_ENV";
  return deployment.replace(
    "image: app:latest\n",
    `image: app:latest\n          env:\n            - name: ${variable}\n              valueFrom:\n                ${ref}:\n                  name: ${source}\n                  key: ${key}\n`,
  );
}
