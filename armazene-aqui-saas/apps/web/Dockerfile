FROM node:22-alpine AS build
WORKDIR /app
# Versões travadas (lockfile com hash de cada pacote): nada novo entra sem passar pelo git.
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# nginx mainline (a linha recomendada pelo projeto, recebe as correções primeiro), sem root, com os pacotes do sistema atualizados no build.
FROM nginxinc/nginx-unprivileged:mainline-alpine
USER root
RUN apk upgrade --no-cache
USER 101
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 8080
