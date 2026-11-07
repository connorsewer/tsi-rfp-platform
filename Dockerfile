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
# Reading scanned pages (parsing step 4) loads one of tesseract.js-core's SIMD builds: relaxed SIMD when the CPU has it, else SIMD.
# tesseract.js 7.0.0 passes a boolean where its Node loader tests for an engine mode, so it takes the plain build today, not the LSTM one;
# both pairs stay (about 13 MB of 44) so a release that fixes that still finds its file. The rest stays out of the image.
# The build fails here if any of the four doesn't load, the way tesseract.js requires them.
RUN cd node_modules/tesseract.js-core && rm -f *.wasm.js tesseract-core.js tesseract-core.wasm tesseract-core-lstm.* && cd /app && node -e "for (const n of ['simd','relaxedsimd','simd-lstm','relaxedsimd-lstm']) require('tesseract.js-core/tesseract-core-' + n)"
# Pictures' display copies (D-234) use sharp's prebuilt libvips; the build fails here if it doesn't load.
RUN node -e "require('sharp')"
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# The app runs as node (start-hosted.sh) and Next writes its prerender cache under .next/server
# at runtime, so node owns .next. Done in the build layer, the run stage copies it as is.
# CI's image job (D-386) passes --max-old-space-size=4096 here: Node's heap on GitHub's runner stops near 2 GB and the
# build's type check needs more (the check job sets the same). Left empty, Railway's build runs as it always has.
ARG BUILD_NODE_OPTIONS=""
RUN NODE_OPTIONS="$BUILD_NODE_OPTIONS" npm run build && rm -rf .next/cache && chown -R node:node .next

# Run stage: the same Node image without the toolchain. It keeps node_modules (tsx included),
# src, scripts and drizzle, because data scripts run in the container with
# `railway ssh -- npx tsx scripts/...` and start-hosted.sh runs tsx for library updates.
FROM ${NODE_IMAGE}
# Word files are read with `unzip -p` (lib/retrieve/import: Add a submitted proposal, library imports,
# answer pictures). The slim image has no unzip, so without this every .docx read fails on live
# ("That file could not be read as a Word document."). The build fails here if it does not run.
RUN apt-get update && apt-get install -y --no-install-recommends unzip && rm -rf /var/lib/apt/lists/* && unzip -v > /dev/null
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
