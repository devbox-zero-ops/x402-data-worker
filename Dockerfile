FROM node:22-alpine

WORKDIR /app

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787

COPY package.json server.json glama.json ./
COPY src/ ./src/
COPY bin/ ./bin/
COPY assets/ ./assets/

RUN chmod +x ./bin/mcp-bridge.mjs

EXPOSE 8787

CMD ["node", "src/server.mjs"]
