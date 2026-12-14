# SPDX-License-Identifier: Apache-2.0
# agent-inbox relay. The relay code is AGPL-3.0-only (see src/relay/LICENSE).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
COPY test ./test
RUN npm run build && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production \
    AGENT_INBOX_HOST=0.0.0.0 \
    AGENT_INBOX_DATA=/data/relay.db \
    PORT=8787
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json LICENSE NOTICE ./
COPY src/relay/LICENSE ./src/relay/LICENSE
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Set AGENT_INBOX_PUBLIC_URL to the address people reach the relay at.
# On a public address also set AGENT_INBOX_CLOSED=1 and AGENT_INBOX_ADMIN_TOKEN.
CMD ["node", "dist/src/cli/index.js", "relay"]
