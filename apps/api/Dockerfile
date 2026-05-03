FROM node:22-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@10.33.0

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
RUN pnpm install --frozen-lockfile

COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @panda-live/shared build
RUN pnpm --filter @panda-live/api build

FROM node:22-alpine
WORKDIR /app
RUN npm install -g pnpm@10.33.0
ENV NODE_ENV=production

COPY package.json pnpm-workspace.yaml ./
COPY pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
RUN pnpm install --prod --frozen-lockfile --filter @panda-live/api...

COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY apps/api/migrations apps/api/migrations

CMD ["pnpm", "--filter", "@panda-live/api", "start"]
