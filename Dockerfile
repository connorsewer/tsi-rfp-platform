# Hosted copy of the app on a host with a persistent disk (docs/DEPLOY.md).
# The app keeps its SQLite db and uploaded files under /app/data: mount a volume there.

# The official Node image through Google's mirror of Docker Hub: same image, same tags, and no
# Docker Hub pull limit, which stopped three Railway builds on 2026-10-09 (429 Too Many Requests).
ARG NODE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim

# Build stage: the compiler toolchain and Next's build cache stay here.
FROM ${NODE_IMAGE} AS build
# better-sqlite3 normally installs a prebuilt binary; the toolchain is the fallback.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && rm -rf .next/cache

# Run stage: the same Node image without the toolchain. It keeps node_modules (tsx included),
# src, scripts and drizzle, because data scripts run in the container with
# `railway ssh -- npx tsx scripts/...` and start-hosted.sh runs tsx for library updates.
FROM ${NODE_IMAGE}
WORKDIR /app
COPY --from=build /app /app
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
# "Today", due-today and overdue follow the team's clock, not the container's UTC (audit T-04).
# TSI is headquartered in Fort Washington, PA. A Railway variable named TZ overrides this.
ENV TZ=America/New_York
ENV DATABASE_PATH=/app/data/hosted.sqlite
EXPOSE 3000
CMD ["sh", "scripts/start-hosted.sh"]
