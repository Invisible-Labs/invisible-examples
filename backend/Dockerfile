# Minimal image: Node 22 on Alpine (pinned by digest), production dependencies only, non-root user.
FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a
ENV NODE_ENV=production DATA_DIR=/app/data
ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
WORKDIR /app
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi && npm cache clean --force
COPY src ./src
# Encrypted transfer records: mount a persistent volume here, writable by the node user (uid 1000).
RUN mkdir -p /app/data && chown node:node /app/data
USER node
VOLUME ["/app/data"]
CMD ["node", "src/server.ts"]
