FROM node:20-alpine AS deps
WORKDIR /workspace
COPY package.json package-lock.json* turbo.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/shared-utils/package.json packages/shared-utils/
COPY packages/shared-validation/package.json packages/shared-validation/
RUN npm install

FROM node:20-alpine AS build
WORKDIR /workspace
# prisma generate looks for OpenSSL to pick the "native" engine; without it Prisma guesses 1.1.x.
RUN apk add --no-cache openssl
# tsc and nest build need more than V8's default heap on a 2 GB server; Node's docs suggest 1536 MB
# there. This stage only: the running API gets its heap from docker-compose.aws.yml (NODE_OPTIONS).
ENV NODE_OPTIONS=--max-old-space-size=1536
COPY --from=deps /workspace/node_modules ./node_modules
COPY . .
# Build shared workspace packages first so apps/api can resolve them
RUN cd packages/shared-types && npx tsc -p tsconfig.json \
 && cd ../shared-utils && npx tsc -p tsconfig.json \
 && cd ../shared-validation && npx tsc -p tsconfig.json
RUN cd apps/api && npx prisma generate && npm run build

FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Need openssl for Prisma at runtime on Alpine
RUN apk add --no-cache openssl
COPY --from=build /workspace/node_modules ./node_modules
COPY --from=build /workspace/packages ./packages
COPY --from=build /workspace/apps/api/dist ./dist
COPY --from=build /workspace/apps/api/prisma ./prisma
COPY --from=build /workspace/apps/api/package.json ./package.json
# The pilot setup and reset CLIs run from dist (`node dist/modules/pilot-setup/cli/pilot-setup.js`); the
# setup file is mounted, never baked in (-v /srv/smartfleet/pilot:/pilot; infrastructure/aws/README.md).
# The commit this image was built from (deploy.sh: --build-arg GIT_COMMIT_SHA=<sha>). GET /api/v1/health
# reports it as `version`, so a deploy can check that the build it made is the one answering. Last, so a
# new commit rebuilds no other layer. Without the argument (Railway), it stays empty.
ARG GIT_COMMIT_SHA=
ENV GIT_COMMIT_SHA=$GIT_COMMIT_SHA
EXPOSE 3000
CMD ["node", "dist/main.js"]
