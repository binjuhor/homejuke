# Built from the folder above, since the web app is part of the server.
FROM node:24-alpine AS app
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build -- --outDir /web

FROM rust:1-alpine AS build
RUN apk add --no-cache musl-dev
WORKDIR /src
ENV CARGO_TARGET_DIR=/build
COPY server/Cargo.toml server/Cargo.lock ./
COPY server/src ./src
RUN --mount=type=cache,id=homejuke-cargo,destination=/usr/local/cargo/registry \
    --mount=type=cache,id=homejuke-build,destination=/build \
    cargo build --release --locked && cp /build/release/homejuke-server /homejuke-server

# Runs the scripts, which may use these tools. Built with "--target scripts".
FROM alpine:3 AS scripts
RUN apk add --no-cache curl ffmpeg python3 yt-dlp
COPY --from=build /homejuke-server /usr/local/bin/homejuke-server
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:8080/health
CMD ["homejuke-server", "run-scripts"]

# Browsers use port 8000. Port 8080 has no login and is only for the scripts, so never publish it.
FROM alpine:3
COPY --from=build /homejuke-server /usr/local/bin/homejuke-server
COPY --from=app /web /srv/homejuke/app
USER 1000:1000
EXPOSE 8000 8080
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:8080/health
CMD ["homejuke-server"]
