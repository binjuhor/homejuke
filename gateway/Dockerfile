FROM node:24-alpine AS app
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM nginx:1.27-alpine
COPY --from=app /app/dist /srv/homejuke/app
# Must come before everything else in the main configuration.
RUN sed -i '1i load_module modules/ngx_http_js_module.so;' /etc/nginx/nginx.conf
COPY gateway/default.conf /etc/nginx/conf.d/default.conf
COPY gateway/api-guard.js /etc/nginx/njs/api-guard.js
COPY gateway/sw.js /srv/gateway/sw.js
COPY --chmod=755 gateway/trusted-proxy.sh /docker-entrypoint.d/05-trusted-proxy.sh
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:8080/login
