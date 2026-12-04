# TASK-071 — Imagen de producción del API Express de StyleMate.
# Contrato v6 §1: Express queda reservado al agente de recomendaciones y al
# health público. Esta imagen NO se despliega automáticamente: requiere
# autorización expresa de Viviana y revisión de ORQ. Sin secretos en la imagen.

# Etapa 1: dependencias de producción desde el lockfile versionado.
FROM node:22-alpine AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Etapa 2: imagen final sin cookies de compilación y sin usuario root.
FROM node:22-alpine
ENV NODE_ENV=production \
    PORT=3000
WORKDIR /app
COPY --from=dependencies --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node src ./src

USER node
EXPOSE 3000

# Health público: sin JWT, sin secretos, sin versión. Se usa `node -e` para no
# instalar curl en la imagen y se fija un timeout propio.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "const http=require('http');const req=http.get({host:'127.0.0.1',port:Number(process.env.PORT)||3000,path:'/api/v1/health'},r=>{process.exit(r.statusCode===200?0:1)});req.on('error',()=>process.exit(1));req.setTimeout(4000,()=>{req.destroy();process.exit(1)})"

CMD ["node", "src/index.js"]
