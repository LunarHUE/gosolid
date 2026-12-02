# syntax=docker/dockerfile:1
#
# Production image for the basic example: one Go binary with the Vite build
# embedded, on a distroless base. The example builds against the packages in
# this repo, so the build context is the repo root:
#
#   docker build -f examples/basic/Dockerfile -t gosolid-basic .
#   docker run --rm -p 8080:8080 gosolid-basic
#
# Docker reads Dockerfile.dockerignore next to this file for that context.
#
# For your own app, drop the repo paths: copy the app into /app, install with
# `bun install --frozen-lockfile`, and skip the package build step. The stages
# stay the same.

ARG GO_VERSION=1.26
ARG BUN_VERSION=1.4.2
ARG NODE_VERSION=24

# 1. Go toolchain and module. gosolid gen reads the app's Go registrations with
#    `go list -export`, which compiles the cgo quickjs-ng engine, so it runs
#    here, where gcc is, and hands its output to the frontend stage.
FROM golang:${GO_VERSION}-bookworm AS go
WORKDIR /src
COPY go/ go/
COPY examples/basic/go.mod examples/basic/*.go examples/basic/
WORKDIR /src/examples/basic
# dist/ must exist for //go:embed; the real build replaces it in stage 3.
RUN --mount=type=cache,target=/root/.cache/go-build \
    --mount=type=cache,target=/go/pkg/mod \
    mkdir -p dist && touch dist/.gitkeep && \
    go run github.com/lunarhue/gosolid/go/cmd/gosolid gen

# 2. Frontend. Builds the workspace packages the example imports, then
#    `vite build` writes routes.json, ssr.js and client/ to dist/.
FROM node:${NODE_VERSION}-bookworm-slim AS node
FROM oven/bun:${BUN_VERSION} AS web
# tsdown, tsc and vite run on Node.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile
COPY --from=go /src/examples/basic/.gosolid/capabilities.gen.d.ts examples/basic/.gosolid/
RUN bun run --filter @lunarhue/gosolid --filter @lunarhue/gosolid-vite build
WORKDIR /src/examples/basic
RUN bun x vite build

# 3. Server. CGO_ENABLED=1 links quickjs-ng into the binary, which embeds dist/.
FROM go AS server
COPY --from=web /src/examples/basic/dist/ dist/
RUN --mount=type=cache,target=/root/.cache/go-build \
    --mount=type=cache,target=/go/pkg/mod \
    CGO_ENABLED=1 go build -trimpath -ldflags "-s -w" -o /out/server .

# 4. Runtime. cc-debian12 has glibc and libgcc for the cgo engine, CA
#    certificates and a nonroot user. Bookworm on both sides keeps glibc in step.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=server /out/server /app/server
USER nonroot:nonroot
EXPOSE 8080
# The server listens on 127.0.0.1 by default, which nothing outside the
# container can reach.
ENTRYPOINT ["/app/server", "--addr", "0.0.0.0:8080"]
