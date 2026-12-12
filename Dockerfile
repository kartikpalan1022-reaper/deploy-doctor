# Deploy Doctor worker image.
# The API runs the same image with `command: node dist/api/main.js` (see compose).
FROM node:20-bookworm-slim AS build

RUN corepack enable
WORKDIR /app

# No lockfile is committed yet. When you add one, copy it here and switch to
# `pnpm install --frozen-lockfile`.
COPY package.json ./
RUN pnpm install --no-frozen-lockfile

COPY prisma ./prisma
RUN pnpm prisma generate

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build


FROM node:20-bookworm-slim AS runtime

# docker CLI: the worker talks to the host daemon through /var/run/docker.sock.
# git: clone the target repo. ca-certificates: HTTPS clone and API calls.
RUN apt-get update \
 && apt-get install -y --no-install-recommends docker.io git ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*

RUN corepack enable
WORKDIR /app

ENV NODE_ENV=production \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY package.json ./

# Chromium for the reproduction step. Browsers live in the image, not the repo.
RUN npx playwright install --with-deps chromium \
 && chmod -R 755 /ms-playwright

# Non-root: the worker only writes inside SANDBOX_WORK_ROOT.
RUN mkdir -p /tmp/deploy-doctor/sandboxes && chown -R node:node /tmp/deploy-doctor /app
USER node

EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/worker/main.js"]
