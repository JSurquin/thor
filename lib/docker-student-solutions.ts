export const DOCKER_EXERCISE_IDS = [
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
  "docker-volume-data",
  "docker-copy-chown",
  "docker-run-single-layer",
  "docker-compose-mem-limit",
  "docker-compose-user",
  "docker-compose-depends-healthy",
] as const;

/** Correction telle qu'un élève la ferait en suivant l'énoncé, pas un simple ajout du mot-clé. */
export function solveLikeStudent(id: string, files: Record<string, string>): Record<string, string> {
  const dockerfile = files["/Dockerfile"] ?? "";
  const compose = files["/docker-compose.yml"] ?? "";
  const ignore = files["/.dockerignore"] ?? "";
  const patch = (path: string, content: string) => ({ ...files, [path]: content });

  switch (id) {
    case "docker-from-alpine":
      return patch("/Dockerfile", "FROM nginx:alpine\nEXPOSE 80\n");
    case "docker-expose-port":
      return patch("/Dockerfile", dockerfile.replace("EXPOSE 3000", "EXPOSE 3000\nEXPOSE 8080"));
    case "docker-workdir-custom":
      return patch("/Dockerfile", dockerfile.replace("WORKDIR /app", "WORKDIR /srv"));
    case "docker-env-node-env":
      return patch("/Dockerfile", dockerfile.replace("WORKDIR /app", "ENV NODE_ENV=production\nWORKDIR /app"));
    case "docker-cmd-node":
      return patch("/Dockerfile", dockerfile.replace('CMD ["npm", "start"]', 'CMD ["node", "index.js"]'));
    case "docker-run-npm-ci":
      return patch("/Dockerfile", dockerfile.replace("RUN npm install", "RUN npm ci"));
    case "docker-user-nonroot":
      return patch("/Dockerfile", dockerfile.replace('CMD ["npm", "start"]', 'USER node\nCMD ["npm", "start"]'));
    case "docker-healthcheck":
      return patch(
        "/Dockerfile",
        `${dockerfile.trimEnd()}\nHEALTHCHECK CMD curl -f http://localhost:3000/ || exit 1\n`,
      );
    case "docker-multistage":
      return patch("/Dockerfile", dockerfile.replace("FROM node:20-alpine", "FROM node:20-alpine AS builder"));
    case "docker-label-maintainer":
      return patch(
        "/Dockerfile",
        dockerfile.replace("FROM node:20-alpine", 'FROM node:20-alpine\nLABEL maintainer="formation@example.com"'),
      );
    case "docker-arg-version":
      return patch(
        "/Dockerfile",
        dockerfile.replace("FROM node:20-alpine", "ARG NODE_VERSION=20\nFROM node:${NODE_VERSION}-alpine"),
      );
    case "docker-entrypoint":
      return patch("/Dockerfile", `${dockerfile.trimEnd()}\nENTRYPOINT ["docker-entrypoint.sh"]\n`);
    case "docker-compose-port-8080":
      return patch("/docker-compose.yml", compose.replace('"3000:3000"', '"8080:8080"'));
    case "docker-compose-volume":
      return patch(
        "/docker-compose.yml",
        `${compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          "    environment:\n      - NODE_ENV=production\n    volumes:\n      - app-data:/app/data\n",
        )}volumes:\n  app-data:\n`,
      );
    case "docker-compose-env-file":
      return patch(
        "/docker-compose.yml",
        compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          "    environment:\n      - NODE_ENV=production\n    env_file: .env\n",
        ),
      );
    case "docker-compose-depends-on":
      return patch(
        "/docker-compose.yml",
        `${compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          "    environment:\n      - NODE_ENV=production\n    depends_on:\n      - db\n",
        )}  db:\n    image: postgres:16-alpine\n`,
      );
    case "docker-compose-network":
      return patch(
        "/docker-compose.yml",
        `${compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          "    environment:\n      - NODE_ENV=production\n    networks:\n      - frontend\n",
        )}networks:\n  frontend:\n`,
      );
    case "docker-compose-restart":
      return patch(
        "/docker-compose.yml",
        compose.replace("  app:\n    build: .\n", "  app:\n    build: .\n    restart: unless-stopped\n"),
      );
    case "docker-compose-redis":
      return patch("/docker-compose.yml", `${compose}  redis:\n    image: redis:7-alpine\n`);
    case "dockerignore-env":
      return patch("/.dockerignore", `${ignore.trimEnd()}\n.env\n`);
    case "docker-copy-package-first":
      return patch(
        "/Dockerfile",
        dockerfile.replace("COPY . .\nRUN npm ci --omit=dev\n", "COPY package*.json ./\nRUN npm ci --omit=dev\n\nCOPY . .\n"),
      );
    case "docker-stop-signal":
      return patch("/Dockerfile", `${dockerfile.trimEnd()}\nSTOPSIGNAL SIGTERM\n`);
    case "docker-compose-healthcheck":
      return patch(
        "/docker-compose.yml",
        compose.replace(
          "    environment:\n      - NODE_ENV=production\n",
          '    environment:\n      - NODE_ENV=production\n    healthcheck:\n      test: ["CMD", "curl", "-f", "http://localhost:3000/"]\n      interval: 30s\n      retries: 3\n',
        ),
      );
    case "docker-compose-profiles":
      return patch(
        "/docker-compose.yml",
        `${compose}  debug:\n    image: node:20-alpine\n    profiles: ["debug"]\n`,
      );
    case "docker-compose-build-args":
      return patch(
        "/docker-compose.yml",
        compose.replace(
          "    build: .\n",
          '    build:\n      context: .\n      args:\n        NODE_VERSION: "20"\n',
        ),
      );
    case "docker-volume-data":
      return patch("/Dockerfile", dockerfile.replace("CMD ", "VOLUME /data\nCMD "));
    case "docker-copy-chown":
      return patch("/Dockerfile", dockerfile.replace("COPY . .", "COPY --chown=node:node . ."));
    case "docker-run-single-layer":
      return patch(
        "/Dockerfile",
        dockerfile.replace(
          "RUN apk add --no-cache curl\nRUN apk add --no-cache git",
          "RUN apk add --no-cache curl && apk add --no-cache git",
        ),
      );
    case "docker-compose-mem-limit":
      return patch("/docker-compose.yml", compose.replace("    build: .\n", "    build: .\n    mem_limit: 256m\n"));
    case "docker-compose-user":
      return patch("/docker-compose.yml", compose.replace("    build: .\n", "    build: .\n    user: node\n"));
    case "docker-compose-depends-healthy":
      return patch(
        "/docker-compose.yml",
        `version: "3.8"

services:
  app:
    build: .
    ports:
      - "3000:3000"
    environment:
      - NODE_ENV=production
    depends_on:
      redis:
        condition: service_healthy
  redis:
    image: redis:7-alpine
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 5
`,
      );
    default:
      throw new Error(id);
  }
}

