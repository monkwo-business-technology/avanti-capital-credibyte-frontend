# syntax=docker/dockerfile:1
# Multi-stage build of the Next.js app (standalone output).
# APP_ENV selects env/<APP_ENV>.env at build time (NEXT_PUBLIC_* values are inlined into the bundle).

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY vendor ./vendor
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ARG APP_ENV=test
ARG NEXT_PUBLIC_API_BASE_URL
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN if [ -z "$NEXT_PUBLIC_API_BASE_URL" ]; then unset NEXT_PUBLIC_API_BASE_URL; fi; npm run build:${APP_ENV}

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
RUN addgroup -S app && adduser -S app -G app
COPY --from=build --chown=app:app /app/.next/standalone ./
COPY --from=build --chown=app:app /app/.next/static ./.next/static
COPY --from=build --chown=app:app /app/public ./public
USER app
EXPOSE 3000
CMD ["node", "server.js"]
