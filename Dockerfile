# ---------- Stage 1: build ----------
FROM node:22-alpine AS build

WORKDIR /app

# Capa de dependencias cacheable: solo se reinstala si cambian los manifiestos.
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Dependencias de producción, sin devDependencies.
RUN npm ci --omit=dev

# ---------- Stage 2: runtime ----------
FROM node:22-alpine AS runtime

ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app

# Usuario sin privilegios (la imagen node ya trae el uid/gid 1000 "node").
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./

USER node

EXPOSE 3000

# El healthcheck usa el propio Node: no hace falta instalar curl/wget en la imagen.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/index.js"]
