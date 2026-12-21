# Abgeholt als Container (z. B. OpenShift hinter oauth-proxy). Läuft mit beliebiger UID.
FROM docker.io/oven/bun:1.4-debian AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run generate && bun run build

FROM docker.io/oven/bun:1.4-debian
WORKDIR /app
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    ABGEHOLT_DATA=/data \
    ABGEHOLT_HOST=0.0.0.0 \
    ABGEHOLT_PORT=4317 \
    HOME=/data/home
COPY --from=build /app /app
RUN bunx playwright install --with-deps chromium \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chgrp -R 0 /data /ms-playwright && chmod -R g=u /data /ms-playwright
VOLUME /data
EXPOSE 4317
CMD ["sh", "-c", "mkdir -p \"$HOME\" && exec bun src/server/main.ts"]
