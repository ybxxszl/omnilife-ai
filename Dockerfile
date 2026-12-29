# syntax=docker/dockerfile:1
# OmniLife AI 自托管镜像（D-040）：多阶段构建，提供 api / web 两个运行目标
# 用法见 README「Docker Compose 部署」与 HELP.md §6；默认配合仓库根 docker-compose.yml 使用。

FROM node:22-bookworm-slim AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
# Prisma 查询引擎在 slim 镜像里需要 openssl 才能正确探测版本（否则回退 1.1.x 运行时加载失败）
RUN apt-get update -y \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@10.0.0
COPY . .
RUN pnpm install --frozen-lockfile

FROM base AS builder
# Next rewrite 目标随构建固化：镜像内默认指向 compose 中的 api 服务
ARG API_INTERNAL_URL=http://api:3001
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
RUN pnpm --filter @omnilife/shared build \
 && pnpm --filter @omnilife/api build \
 && pnpm --filter @omnilife/web build

# API 运行镜像：启动时先应用数据库迁移，再启动服务（默认端口 3001）
FROM builder AS api
ENV NODE_ENV=production
EXPOSE 3001
CMD ["sh", "-c", "pnpm --filter @omnilife/api exec prisma migrate deploy && node apps/api/dist/main.js"]

# Web 运行镜像：运行期服务端页面请求同样需要 API_INTERNAL_URL（默认指向 compose 的 api 服务）
FROM builder AS web
ENV NODE_ENV=production
ARG API_INTERNAL_URL=http://api:3001
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
EXPOSE 3000
CMD ["pnpm", "--filter", "@omnilife/web", "exec", "next", "start", "-H", "0.0.0.0", "-p", "3000"]
