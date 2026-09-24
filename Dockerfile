# Hosted copy of the app on a host with a persistent disk (docs/DEPLOY.md).
# The app keeps its SQLite db and uploaded files under /app/data: mount a volume there.
FROM node:22-bookworm-slim
# better-sqlite3 normally installs a prebuilt binary; the toolchain is the fallback.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build
ENV NODE_ENV=production
# "Today", due-today and overdue follow the team's clock, not the container's UTC (audit T-04).
# TSI is headquartered in Fort Washington, PA. A Railway variable named TZ overrides this.
ENV TZ=America/New_York
ENV DATABASE_PATH=/app/data/hosted.sqlite
EXPOSE 3000
CMD ["sh", "scripts/start-hosted.sh"]
