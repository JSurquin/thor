// Contrôle kubectl apply -f . pour le navigateur.
// Le succès et l'échec suivent l'API Kubernetes utilisée par kind et RKE2.
// Aucun cluster n'est contacté : Vercel ne peut pas en lancer un.

export type KubectlLogLine = {
  stream: "stdout" | "stderr";
  text: string;
};

export type KubectlApplyReport = {
  ok: boolean;
  command: string;
  lines: KubectlLogLine[];
  error?: string;
};

type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml };
type YamlMap = { [key: string]: Yaml };

const COMMAND = "kubectl apply -f .";
const BUILTIN_NAMESPACES = new Set(["default", "kube-system", "kube-public", "kube-node-lease"]);
const CLUSTER_SCOPED = new Set([
  "Namespace",
  "PersistentVolume",
  "ClusterRole",
  "ClusterRoleBinding",
  "IngressClass",
  "StorageClass",
  "Node",
]);
const KINDS: Record<string, Set<string>> = {
  v1: new Set(["Pod", "Service", "ConfigMap", "Secret", "Namespace", "PersistentVolumeClaim", "ServiceAccount", "PersistentVolume", "Endpoints", "LimitRange", "ResourceQuota"]),
  "apps/v1": new Set(["Deployment", "StatefulSet", "DaemonSet", "ReplicaSet"]),
  "networking.k8s.io/v1": new Set(["Ingress", "NetworkPolicy", "IngressClass"]),
  "autoscaling/v2": new Set(["HorizontalPodAutoscaler"]),
  "autoscaling/v1": new Set(["HorizontalPodAutoscaler"]),
  "batch/v1": new Set(["Job", "CronJob"]),
  "rbac.authorization.k8s.io/v1": new Set(["Role", "ClusterRole", "RoleBinding", "ClusterRoleBinding"]),
  "policy/v1": new Set(["PodDisruptionBudget"]),
};
const RESOURCE: Record<string, string> = {
  Deployment: "deployment.apps",
  StatefulSet: "statefulset.apps",
  DaemonSet: "daemonset.apps",
  ReplicaSet: "replicaset.apps",
  Service: "service",
  ConfigMap: "configmap",
  Secret: "secret",
  Namespace: "namespace",
  Ingress: "ingress.networking.k8s.io",
  NetworkPolicy: "networkpolicy.networking.k8s.io",
  IngressClass: "ingressclass.networking.k8s.io",
  HorizontalPodAutoscaler: "horizontalpodautoscaler.autoscaling",
  PersistentVolumeClaim: "persistentvolumeclaim",
  PersistentVolume: "persistentvolume",
  Pod: "pod",
  ServiceAccount: "serviceaccount",
  Job: "job.batch",
  CronJob: "cronjob.batch",
  Role: "role.rbac.authorization.k8s.io",
  ClusterRole: "clusterrole.rbac.authorization.k8s.io",
  RoleBinding: "rolebinding.rbac.authorization.k8s.io",
  ClusterRoleBinding: "clusterrolebinding.rbac.authorization.k8s.io",
  PodDisruptionBudget: "poddisruptionbudget.policy",
  Endpoints: "endpoints",
  LimitRange: "limitrange",
  ResourceQuota: "resourcequota",
};

export function exerciseChecksKubectlApply(exercise: { id: string; templateId: string }): boolean {
  return exercise.templateId === "kubernetes" && exercise.id.startsWith("k8s-");
}

export function lintKubectlApply(files: Record<string, string>): KubectlApplyReport {
  const lines: KubectlLogLine[] = [out(`etudiant@thor:/lab$ ${COMMAND}`)];
  const manifests = Object.entries(files)
    .filter(([path]) => isManifestPath(path))
    .map(([path, content]) => ({ path: displayPath(path), content }))
    .sort((a, b) => a.path.localeCompare(b.path));
  if (manifests.length === 0) {
    return fail(lines, "error: no objects passed to apply");
  }

  const docs: { file: string; body: YamlMap }[] = [];
  for (const manifest of manifests) {
    const parsed = parseYamlDocuments(manifest.content);
    if (!parsed.ok) {
      return fail(lines, `error: error parsing ${manifest.path}: error converting YAML to JSON: yaml: line ${parsed.line}: ${parsed.message}`);
    }
    for (const body of parsed.docs) docs.push({ file: manifest.path, body });
  }
  if (docs.length === 0) return fail(lines, "error: no objects passed to apply");

  const namespaces = new Set(BUILTIN_NAMESPACES);
  for (const doc of docs) {
    const error = validateDoc(doc.file, doc.body, namespaces);
    if (error) return fail(lines, error);
    const kind = str(doc.body.kind);
    const meta = asMap(doc.body.metadata);
    if (kind === "Namespace") namespaces.add(str(meta.name));
    lines.push(out(`${RESOURCE[kind] ?? kind.toLowerCase()}/${str(meta.name)} created`));
  }
  return { ok: true, command: COMMAND, lines };
}

function validateDoc(file: string, body: YamlMap, namespaces: Set<string>): string | null {
  const apiVersion = str(body.apiVersion);
  const kind = str(body.kind);
  const meta = asMap(body.metadata);
  const name = str(meta.name);
  if (!apiVersion || !kind) {
    return schema(file, `${kind || "Object"}: missing required field "apiVersion" or "kind"`);
  }
  const known = KINDS[apiVersion];
  if (!known || !known.has(kind)) {
    return `error: resource mapping not found for name: "${name || "unnamed"}" namespace: "${str(meta.namespace)}" from "${file}": no matches for kind "${kind}" in version "${apiVersion}"\nensure CRDs are installed first`;
  }
  if (!name) return schema(file, `ValidationError(${kind}.metadata): missing required field "name"`);
  if (!isDns1123(name)) {
    return invalid(kind, name, `metadata.name: Invalid value: "${name}": a DNS-1123 subdomain must consist of lower case alphanumeric characters, '-' or '.', and must start and end with an alphanumeric character`);
  }
  const namespace = str(meta.namespace);
  if (CLUSTER_SCOPED.has(kind)) {
    if (namespace) return invalid(kind, name, `metadata.namespace: Invalid value: "${namespace}": the namespace must be empty`);
  } else if (namespace && !namespaces.has(namespace)) {
    return `Error from server (NotFound): error when creating "${file}": namespaces "${namespace}" not found`;
  }

  if (kind === "Deployment" || kind === "StatefulSet" || kind === "DaemonSet" || kind === "ReplicaSet") {
    return validateWorkload(file, kind, name, asMap(body.spec));
  }
  if (kind === "Pod") return validatePodSpec(file, kind, name, "spec", asMap(body.spec));
  if (kind === "Service") return validateService(file, name, asMap(body.spec));
  if (kind === "ConfigMap") return validateStringMap(file, kind, name, body.data, "data");
  if (kind === "Secret") return validateStringMap(file, kind, name, body.data, "data") ?? validateStringMap(file, kind, name, body.stringData, "stringData");
  if (kind === "Ingress") return validateIngress(file, name, asMap(body.spec));
  if (kind === "HorizontalPodAutoscaler") return validateHpa(file, name, asMap(body.spec));
  if (kind === "PersistentVolumeClaim") return validatePvc(file, name, asMap(body.spec));
  if (kind === "NetworkPolicy") {
    const spec = asMap(body.spec);
    if (!("podSelector" in spec)) return schema(file, "ValidationError(NetworkPolicy.spec): missing required field \"podSelector\"");
  }
  if (kind === "Job") {
    const podSpec = asMap(asMap(asMap(body.spec).template).spec);
    const policy = str(podSpec.restartPolicy);
    if (policy !== "Never" && policy !== "OnFailure") {
      return invalid(kind, name, `spec.template.spec.restartPolicy: Required value: valid values are "Never" and "OnFailure"`);
    }
    return validatePodSpec(file, kind, name, "spec.template.spec", podSpec);
  }
  return null;
}

function validateWorkload(file: string, kind: string, name: string, spec: YamlMap): string | null {
  if (!("selector" in spec)) return schema(file, `ValidationError(${kind}.spec): missing required field "selector"`);
  if (!("template" in spec)) return schema(file, `ValidationError(${kind}.spec): missing required field "template"`);
  if ("replicas" in spec && !isWhole(spec.replicas)) {
    return schema(file, `ValidationError(${kind}.spec.replicas): invalid type: expected integer`);
  }
  if (isWhole(spec.replicas) && Number(spec.replicas) < 0) {
    return invalid(kind, name, "spec.replicas: Invalid value: must be greater than or equal to 0");
  }
  const strategy = asMap(spec.strategy);
  const strategyType = str(strategy.type);
  if (strategyType && strategyType !== "RollingUpdate" && strategyType !== "Recreate") {
    return invalid(kind, name, `spec.strategy.type: Unsupported value: "${strategyType}": supported values: "Recreate", "RollingUpdate"`);
  }
  const selector = asMap(asMap(spec.selector).matchLabels);
  const template = asMap(spec.template);
  const labels = asMap(asMap(template.metadata).labels);
  for (const [key, value] of Object.entries(selector)) {
    if (str(labels[key]) !== str(value)) {
      return invalid(kind, name, `spec.template.metadata.labels: Invalid value: ${JSON.stringify(labels)}: \`selector\` does not match template \`labels\``);
    }
  }
  return validatePodSpec(file, kind, name, "spec.template.spec", asMap(template.spec));
}

function validatePodSpec(file: string, kind: string, name: string, prefix: string, spec: YamlMap): string | null {
  const containers = asList(spec.containers);
  if (containers.length === 0) return schema(file, `ValidationError(${kind}.${prefix}.containers): missing required field "containers"`);
  const initError = validateContainers(file, kind, name, `${prefix}.initContainers`, spec.initContainers);
  if (initError) return initError;
  const containerError = validateContainers(file, kind, name, `${prefix}.containers`, spec.containers);
  if (containerError) return containerError;
  if ("nodeSelector" in spec && !isStringMap(spec.nodeSelector)) {
    return schema(file, `ValidationError(${kind}.${prefix}.nodeSelector): invalid type: expected object of strings`);
  }
  if ("serviceAccountName" in spec && typeof spec.serviceAccountName !== "string") {
    return schema(file, `ValidationError(${kind}.${prefix}.serviceAccountName): invalid type: expected string`);
  }
  if ("tolerations" in spec && !Array.isArray(spec.tolerations)) {
    return schema(file, `ValidationError(${kind}.${prefix}.tolerations): invalid type: expected array`);
  }
  if ("affinity" in spec && (typeof spec.affinity !== "object" || spec.affinity == null || Array.isArray(spec.affinity))) {
    return schema(file, `ValidationError(${kind}.${prefix}.affinity): invalid type: expected object`);
  }
  if ("securityContext" in spec) {
    const context = asMap(spec.securityContext);
    if ("runAsNonRoot" in context && typeof context.runAsNonRoot !== "boolean") {
      return schema(file, `ValidationError(${kind}.${prefix}.securityContext.runAsNonRoot): invalid type: expected boolean`);
    }
  }
  return null;
}

function validateContainers(file: string, kind: string, name: string, path: string, value: Yaml | undefined): string | null {
  if (value == null) return null;
  if (!Array.isArray(value)) return schema(file, `ValidationError(${kind}.${path}): invalid type: expected array`);
  for (let index = 0; index < value.length; index++) {
    const container = asMap(value[index]);
    const where = `${path}[${index}]`;
    if (!str(container.name)) return schema(file, `ValidationError(${kind}.${where}): missing required field "name"`);
    if (!str(container.image)) return schema(file, `ValidationError(${kind}.${where}): missing required field "image"`);
    const pull = str(container.imagePullPolicy);
    if (pull && pull !== "Always" && pull !== "IfNotPresent" && pull !== "Never") {
      return invalid(kind, name, `${where}.imagePullPolicy: Unsupported value: "${pull}": supported values: "Always", "IfNotPresent", "Never"`);
    }
    const ports = container.ports;
    if (ports != null) {
      if (!Array.isArray(ports)) return schema(file, `ValidationError(${kind}.${where}.ports): invalid type: expected array`);
      for (let portIndex = 0; portIndex < ports.length; portIndex++) {
        const port = asMap(ports[portIndex]);
        if (!isPort(port.containerPort)) {
          return schema(file, `ValidationError(${kind}.${where}.ports[${portIndex}].containerPort): Invalid value: ${JSON.stringify(port.containerPort)}: must be between 1 and 65535`);
        }
      }
    }
    const resources = asMap(container.resources);
    const quantityError = validateQuantities(file, kind, `${where}.resources.requests`, resources.requests)
      ?? validateQuantities(file, kind, `${where}.resources.limits`, resources.limits);
    if (quantityError) return quantityError;
    for (const probe of ["livenessProbe", "readinessProbe", "startupProbe"] as const) {
      if (!(probe in container)) continue;
      const body = asMap(container[probe]);
      const hasHandler = "httpGet" in body || "tcpSocket" in body || "exec" in body || "grpc" in body;
      if (!hasHandler) return invalid(kind, name, `${where}.${probe}: Required value: must specify a handler type`);
      const http = asMap(body.httpGet);
      if ("httpGet" in body && !isPort(http.port) && !str(http.port)) {
        return schema(file, `ValidationError(${kind}.${where}.${probe}.httpGet): missing required field "port"`);
      }
    }
    const envError = validateEnv(file, kind, where, container.env);
    if (envError) return envError;
  }
  return null;
}

function validateEnv(file: string, kind: string, where: string, value: Yaml | undefined): string | null {
  if (value == null) return null;
  if (!Array.isArray(value)) return schema(file, `ValidationError(${kind}.${where}.env): invalid type: expected array`);
  for (let index = 0; index < value.length; index++) {
    const entry = asMap(value[index]);
    if (!str(entry.name)) return schema(file, `ValidationError(${kind}.${where}.env[${index}]): missing required field "name"`);
    const from = asMap(entry.valueFrom);
    for (const ref of ["secretKeyRef", "configMapKeyRef"] as const) {
      if (!(ref in from)) continue;
      const body = asMap(from[ref]);
      if (!str(body.name) || !str(body.key)) {
        return schema(file, `ValidationError(${kind}.${where}.env[${index}].valueFrom.${ref}): missing required field "name" or "key"`);
      }
    }
  }
  return null;
}

function validateService(file: string, name: string, spec: YamlMap): string | null {
  const type = str(spec.type) || "ClusterIP";
  if (!["ClusterIP", "NodePort", "LoadBalancer", "ExternalName"].includes(type)) {
    return invalid("Service", name, `spec.type: Unsupported value: "${type}"`);
  }
  if (type === "ExternalName") {
    if (!str(spec.externalName)) return schema(file, "ValidationError(Service.spec): missing required field \"externalName\"");
    return null;
  }
  const ports = asList(spec.ports);
  if (ports.length === 0) return schema(file, "ValidationError(Service.spec): missing required field \"ports\"");
  for (let index = 0; index < ports.length; index++) {
    const port = asMap(ports[index]);
    if (!isPort(port.port)) return schema(file, `ValidationError(Service.spec.ports[${index}].port): Invalid value: must be between 1 and 65535`);
    if ("targetPort" in port && !isPort(port.targetPort) && !str(port.targetPort)) {
      return schema(file, `ValidationError(Service.spec.ports[${index}].targetPort): Invalid value`);
    }
    if ("nodePort" in port) {
      if (type === "ClusterIP") {
        return invalid("Service", name, `spec.ports[${index}].nodePort: Forbidden: may not be set when \`type\` is 'ClusterIP'`);
      }
      const nodePort = Number(port.nodePort);
      if (!isWhole(port.nodePort) || nodePort < 30000 || nodePort > 32767) {
        return invalid("Service", name, `spec.ports[${index}].nodePort: Invalid value: ${String(port.nodePort)}: provided port is not in the valid range. The range of valid ports is 30000-32767`);
      }
    }
  }
  return null;
}

function validateIngress(file: string, name: string, spec: YamlMap): string | null {
  for (const rule of asList(spec.rules)) {
    const http = asMap(asMap(rule).http);
    for (let index = 0; index < asList(http.paths).length; index++) {
      const path = asMap(asList(http.paths)[index]);
      const pathType = str(path.pathType);
      if (!["Prefix", "Exact", "ImplementationSpecific"].includes(pathType)) {
        return invalid("Ingress", name, `spec.rules[].http.paths[${index}].pathType: Unsupported value: "${pathType || "<empty>"}": supported values: "Exact", "ImplementationSpecific", "Prefix"`);
      }
      const service = asMap(asMap(path.backend).service);
      const port = asMap(service.port);
      if (!str(service.name) || (!isPort(port.number) && !str(port.name))) {
        return schema(file, `ValidationError(Ingress.spec.rules): backend service name and port are required`);
      }
    }
  }
  return null;
}

function validateHpa(file: string, name: string, spec: YamlMap): string | null {
  const ref = asMap(spec.scaleTargetRef);
  if (!str(ref.kind) || !str(ref.name)) return schema(file, "ValidationError(HorizontalPodAutoscaler.spec.scaleTargetRef): missing required field \"kind\" or \"name\"");
  if (!isWhole(spec.maxReplicas) || Number(spec.maxReplicas) < 1) {
    return schema(file, "ValidationError(HorizontalPodAutoscaler.spec.maxReplicas): must be greater than or equal to 1");
  }
  if ("minReplicas" in spec && (!isWhole(spec.minReplicas) || Number(spec.minReplicas) < 1)) {
    return schema(file, "ValidationError(HorizontalPodAutoscaler.spec.minReplicas): must be greater than or equal to 1");
  }
  if (isWhole(spec.minReplicas) && Number(spec.minReplicas) > Number(spec.maxReplicas)) {
    return invalid("HorizontalPodAutoscaler", name, `spec.maxReplicas: Invalid value: ${String(spec.maxReplicas)}: must be greater than or equal to minReplicas`);
  }
  return null;
}

function validatePvc(file: string, name: string, spec: YamlMap): string | null {
  const modes = asList(spec.accessModes).map(str);
  const allowed = new Set(["ReadWriteOnce", "ReadOnlyMany", "ReadWriteMany", "ReadWriteOncePod"]);
  if (modes.length === 0 || modes.some((mode) => !allowed.has(mode))) {
    return schema(file, "ValidationError(PersistentVolumeClaim.spec.accessModes): unsupported or missing access mode");
  }
  const storage = str(asMap(asMap(spec.resources).requests).storage);
  if (!isQuantity(storage)) return invalid("PersistentVolumeClaim", name, `spec.resources.requests.storage: Invalid value: "${storage}": invalid quantity`);
  return null;
}

function validateStringMap(file: string, kind: string, name: string, value: Yaml | undefined, field: string): string | null {
  if (value == null) return null;
  if (!isStringMap(value)) {
    return schema(file, `ValidationError(${kind}.${field}): invalid type for ${field}: expected object of strings`);
  }
  return null;
}

function validateQuantities(file: string, kind: string, path: string, value: Yaml | undefined): string | null {
  if (value == null) return null;
  if (typeof value !== "object" || Array.isArray(value)) return schema(file, `ValidationError(${kind}.${path}): invalid type: expected object`);
  for (const [key, quantity] of Object.entries(value)) {
    if (!isQuantity(str(quantity))) return invalid(kind, "", `${path}.${key}: Invalid value: "${str(quantity)}": invalid quantity`.replace("  ", " "));
  }
  return null;
}

function isManifestPath(path: string): boolean {
  const name = path.split("/").pop()?.toLowerCase() ?? "";
  if (name === "docker-compose.yml" || name === "docker-compose.yaml" || name === "compose.yml" || name === "compose.yaml") return false;
  return name.endsWith(".yaml") || name.endsWith(".yml");
}

function displayPath(path: string): string {
  return path.replace(/^\/+/, "");
}

function schema(file: string, detail: string): string {
  return `error: error validating "${file}": error validating data: ${detail}; if you choose to ignore these errors, turn validation off with --validate=false`;
}

function invalid(kind: string, name: string, detail: string): string {
  return `The ${kind} "${name}" is invalid: ${detail}`;
}

function isDns1123(value: string): boolean {
  return value.length <= 253 && /^[a-z0-9]([-a-z0-9.]*[a-z0-9])?$/.test(value);
}

function isPort(value: Yaml | undefined): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
}

function isWhole(value: Yaml | undefined): boolean {
  return typeof value === "number" && Number.isInteger(value);
}

function isQuantity(value: string): boolean {
  return /^[0-9]+(\.[0-9]+)?(m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)?$/.test(value);
}

function isStringMap(value: Yaml | undefined): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every((item) => typeof item === "string");
}

function str(value: Yaml | undefined): string {
  return value == null ? "" : String(value);
}

function asMap(value: Yaml | undefined): YamlMap {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value;
}

function asList(value: Yaml | undefined): Yaml[] {
  return Array.isArray(value) ? value : [];
}

function fail(lines: KubectlLogLine[], error: string): KubectlApplyReport {
  lines.push(err(error));
  return { ok: false, command: COMMAND, lines, error };
}

function out(text: string): KubectlLogLine {
  return { stream: "stdout", text };
}

function err(text: string): KubectlLogLine {
  return { stream: "stderr", text };
}

function parseYamlDocuments(source: string):
  | { ok: true; docs: YamlMap[] }
  | { ok: false; line: number; message: string } {
  const docs: YamlMap[] = [];
  const parts = source.split(/\r?\n/);
  let current: string[] = [];
  let start = 1;
  const flush = (line: number) => {
    const text = current.join("\n");
    current = [];
    if (!text.trim() || text.trim().startsWith("#") && !text.includes(":")) return;
    const parsed = parseYaml(text, start);
    if (!parsed.ok) return parsed;
    if (Object.keys(parsed.value).length > 0) docs.push(parsed.value);
    start = line + 1;
  };
  for (let index = 0; index < parts.length; index++) {
    if ((parts[index] ?? "").trim() === "---") {
      const flushed = flush(index + 1);
      if (flushed && !flushed.ok) return flushed;
      start = index + 2;
      continue;
    }
    current.push(parts[index] ?? "");
  }
  const flushed = flush(parts.length);
  if (flushed && !flushed.ok) return flushed;
  return { ok: true, docs };
}

function parseYaml(source: string, lineOffset: number):
  | { ok: true; value: YamlMap }
  | { ok: false; line: number; message: string } {
  const root: YamlMap = {};
  type Frame = { indent: number; map: YamlMap | null; seq: Yaml[] | null; pendingKey: string | null };
  const stack: Frame[] = [{ indent: -1, map: root, seq: null, pendingKey: null }];
  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index] ?? "";
    if (raw.includes("\t")) return { ok: false, line: lineOffset + index, message: "found a tab character where an indentation space is expected" };
    const stripped = stripComment(raw).trimEnd();
    if (!stripped.trim()) continue;
    const indent = stripped.match(/^ */)?.[0].length ?? 0;
    const content = stripped.slice(indent);
    while (stack.length > 1 && indent < stack[stack.length - 1]!.indent) stack.pop();
    let frame = stack[stack.length - 1]!;
    if (frame.pendingKey && frame.map && indent > frame.indent) {
      if (content.startsWith("- ")) {
        const seq: Yaml[] = [];
        frame.map[frame.pendingKey] = seq;
        frame.pendingKey = null;
        frame = { indent, map: null, seq, pendingKey: null };
        stack.push(frame);
      } else {
        const map: YamlMap = {};
        frame.map[frame.pendingKey] = map;
        frame.pendingKey = null;
        frame = { indent, map, seq: null, pendingKey: null };
        stack.push(frame);
      }
    }
    if (content.startsWith("- ")) {
      if (!frame.seq) return { ok: false, line: lineOffset + index, message: "did not find expected '-' indicator" };
      const itemText = content.slice(2).trim();
      if (itemText.includes(":") && !itemText.startsWith("\"") && !itemText.startsWith("'")) {
        const nested: YamlMap = {};
        const [key, ...rest] = splitKey(itemText);
        const valueText = rest.join(":").trim();
        if (!key) return { ok: false, line: lineOffset + index, message: "did not find expected key" };
        if (!valueText) {
          frame.seq.push(nested);
          stack.push({ indent: indent + 2, map: nested, seq: null, pendingKey: key });
        } else {
          nested[key] = parseInline(valueText) ?? parseScalar(valueText);
          frame.seq.push(nested);
          stack.push({ indent: indent + 2, map: nested, seq: null, pendingKey: null });
        }
      } else {
        frame.seq.push(parseScalar(itemText));
      }
      continue;
    }
    if (!frame.map) return { ok: false, line: lineOffset + index, message: "mapping values are not allowed in this context" };
    if (frame.pendingKey) frame.map[frame.pendingKey] = {};
    if (!content.includes(":")) return { ok: false, line: lineOffset + index, message: "did not find expected key" };
    const [key, ...rest] = splitKey(content);
    if (!key) return { ok: false, line: lineOffset + index, message: "did not find expected key" };
    const valueText = rest.join(":").trim();
    if (!valueText) {
      frame.pendingKey = key;
      continue;
    }
    frame.map[key] = parseInline(valueText) ?? parseScalar(valueText);
    frame.pendingKey = null;
  }
  const last = stack[stack.length - 1];
  if (last?.pendingKey && last.map) last.map[last.pendingKey] = {};
  return { ok: true, value: root };
}

function splitKey(content: string): string[] {
  const match = /^("[^"]*"|'[^']*'|[^:]+):(.*)$/.exec(content);
  if (!match) return [content];
  return [unquote(match[1]!.trim()), match[2] ?? ""];
}

function parseInline(value: string): Yaml | undefined {
  const trimmed = value.trim();
  if (trimmed === "{}") return {};
  if (trimmed === "[]") return [];
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(",").map((part) => parseScalar(part.trim()));
  }
  return undefined;
}

function parseScalar(value: string): Yaml {
  const raw = value.trim();
  const quoted = (raw.startsWith("\"") && raw.endsWith("\"")) || (raw.startsWith("'") && raw.endsWith("'"));
  const trimmed = unquote(raw);
  if (!quoted) {
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    if (trimmed === "null" || trimmed === "~") return null;
    if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
    if (/^-?\d+\.\d+$/.test(trimmed)) return Number(trimmed);
  }
  return trimmed;
}

function stripComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "\"" || char === "'") {
      quote = char;
      continue;
    }
    if (char === "#" && (i === 0 || line[i - 1] === " ")) return line.slice(0, i);
  }
  return line;
}

function unquote(value: string): string {
  if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}
