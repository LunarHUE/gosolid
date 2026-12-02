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
# For a standalone app, this collapses to 3 stages (`web` and `server` run in
# parallel under BuildKit):
#   1. web: COPY package.json bun.lock ./ -> bun install --frozen-lockfile -> COPY . . -> vite build
#   2. server: golang:1.26-bookworm -> COPY go.mod go.sum ./ -> go mod download -> COPY . . ->
#      COPY --from=web /app/dist dist -> CGO_ENABLED=1 go build -trimpath -ldflags "-s -w" -o /out/server .
#   3. runtime: gcr.io/distroless/cc-debian12:nonroot -> COPY --from=server /out/server /app/server
#
# `gosolid gen` is types-only and not needed for `vite build` (run `tsc` in CI).

ARG GO_VERSION=1.26
ARG BUN_VERSION=1.4.2
ARG NODE_VERSION=24

# 1. Frontend. Installs dependencies before copying sources so `bun install`
#    stays cached across code edits, then builds the workspace packages and
#    runs `vite build` to emit dist/ (routes.json, ssr.js, client/).
FROM node:${NODE_VERSION}-bookworm-slim AS node
FROM oven/bun:${BUN_VERSION} AS web
# tsdown, tsc and vite run on Node.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /src
COPY package.json bun.lock ./
COPY packages/router/package.json packages/router/
COPY packages/vite/package.json packages/vite/
COPY packages/cli/package.json packages/cli/
COPY packages/create-gosolid/package.json packages/create-gosolid/
COPY packages/create-gosolid/templates/base/package.json packages/create-gosolid/templates/base/
COPY packages/create-gosolid/templates/monorepo/apps/web/package.json packages/create-gosolid/templates/monorepo/apps/web/
COPY packages/create-gosolid/templates/monorepo/packages/ui/package.json packages/create-gosolid/templates/monorepo/packages/ui/
COPY examples/basic/package.json examples/basic/
COPY examples/peek-graphql/package.json examples/peek-graphql/
COPY examples/tailwind/package.json examples/tailwind/
COPY e2e/package.json e2e/
COPY scripts/package.json scripts/
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages/router packages/router
COPY packages/vite packages/vite
COPY skills skills
COPY ERRORS.md ./
RUN bun run --filter @lunarhue/gosolid --filter @lunarhue/gosolid-vite build
COPY examples/basic examples/basic
WORKDIR /src/examples/basic
RUN bun x vite build

# 2. Server. Runs in parallel with `web` up until `COPY --from=web`.
#    CGO_ENABLED=1 links quickjs-ng into the binary, which embeds dist/.
FROM golang:${GO_VERSION}-bookworm AS server
WORKDIR /src
COPY go/ go/
COPY examples/basic/go.mod examples/basic/*.go examples/basic/
WORKDIR /src/examples/basic
COPY --from=web /src/examples/basic/dist/ dist/
RUN --mount=type=cache,target=/root/.cache/go-build \
    --mount=type=cache,target=/go/pkg/mod \
    CGO_ENABLED=1 go build -trimpath -ldflags "-s -w" -o /out/server .

# 3. Runtime. cc-debian12 has glibc and libgcc for the cgo engine, CA
#    certificates and a nonroot user. Bookworm on both sides keeps glibc in step.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=server /out/server /app/server
USER nonroot:nonroot
EXPOSE 8080
# The server listens on 127.0.0.1 by default, which nothing outside the
# container can reach.
ENTRYPOINT ["/app/server", "--addr", "0.0.0.0:8080"]
