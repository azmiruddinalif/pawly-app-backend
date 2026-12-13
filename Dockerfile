# syntax=docker/dockerfile:1

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-alpine AS base
RUN apk add --no-cache openssl
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS development
ENV NODE_ENV=development
COPY . .
RUN npx prisma generate
EXPOSE 3000
CMD ["npm", "run", "start:dev"]

# Also used by the one-shot `migrate` compose service, which needs the Prisma CLI.
FROM deps AS build
COPY . .
RUN npx prisma generate && npm run build

FROM base AS production-deps
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

FROM base AS production
ENV NODE_ENV=production
# Reported by /api/health/live so deploy checks can confirm which build is serving.
ARG GIT_COMMIT
ENV GIT_COMMIT=${GIT_COMMIT}
COPY --from=production-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
# Pet photos (local storage); mount a volume here so uploads survive container rebuilds.
RUN mkdir -p /app/uploads && chown node:node /app/uploads
USER node
EXPOSE 3000
CMD ["node", "dist/main.js"]

# Render (render.yaml): the last stage is the one Render builds. Same runtime as `production`,
# plus the Prisma CLI so pending migrations are applied before the API starts
# (the free plan has no pre-deploy command). Compose always names its target, so it is unaffected.
FROM production AS render
USER root
COPY --chown=node:node prisma ./prisma
RUN npm install --no-save --no-audit --no-fund prisma@6.19.3 && npm cache clean --force \
  && chown -R node:node /app/node_modules
USER node
CMD ["sh", "-c", "npx prisma migrate deploy && exec node dist/main.js"]
