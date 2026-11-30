# --- build ---
FROM node:22-alpine AS build
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json package-lock.json* ./
RUN npm ci || npm install
COPY prisma ./prisma
RUN npx prisma generate
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# --- dependências de produção ---
FROM build AS prod-deps
RUN npm prune --omit=dev

# --- runtime ---
FROM node:22-alpine
WORKDIR /app
RUN apk add --no-cache openssl tini && addgroup -S aq && adduser -S aq -G aq
ENV NODE_ENV=production
COPY --from=prod-deps --chown=aq:aq /app/node_modules ./node_modules
COPY --from=build --chown=aq:aq /app/dist ./dist
COPY --from=build --chown=aq:aq /app/prisma ./prisma
COPY --chown=aq:aq package.json docker-entrypoint.sh ./
RUN chmod +x docker-entrypoint.sh
USER aq
EXPOSE 3333
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3333/api/health || exit 1
ENTRYPOINT ["/sbin/tini", "--", "./docker-entrypoint.sh"]
CMD ["node", "dist/server.js"]
