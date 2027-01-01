FROM node:24.22.3-alpine AS build
WORKDIR /app
COPY . .
ARG COMMIT_SHA
ARG BUILD_ID
RUN --mount=type=secret,id=proxy_ca \
    if [ -f /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi; \
    npm ci --no-audit --no-fund && \
    COMMIT_SHA="$COMMIT_SHA" BUILD_ID="$BUILD_ID" VITE_SUPABASE_URL=http://127.0.0.1 \
    VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_build_placeholder npm run build && rm dist/runtime-config.js && chmod -R a+rX dist

FROM nginx:1.30.1-alpine AS web
RUN rm /etc/nginx/conf.d/default.conf
COPY infra/self-host/nginx/site.conf infra/self-host/nginx/common.conf /etc/nginx/conf.d/
COPY infra/self-host/nginx/routes.conf infra/self-host/nginx/proxy-*-headers.conf /etc/nginx/
COPY --chmod=u=rwX,go=rX infra/self-host/mail/ /srv/mail/
COPY --from=build /app/dist/ /usr/share/nginx/html/
COPY --chmod=0644 infra/self-host/nginx/maintenance.html /usr/share/nginx/html/maintenance.html

FROM node:24.22.3-alpine AS services
WORKDIR /app
ENV NODE_ENV=production
COPY --chown=node:node package.json package-lock.json ./
RUN --mount=type=secret,id=proxy_ca \
    if [ -f /run/secrets/proxy_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/proxy_ca; fi; \
    npm ci --omit=dev --no-audit --no-fund
COPY --chown=node:node server/ server/
COPY --chown=node:node scripts/runtime-config.mjs scripts/legal-publication.mjs scripts/
COPY --chown=node:node src/legal/routes.js src/legal/
COPY --chown=node:node src/runtime-flags.js src/
USER node
