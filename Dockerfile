FROM node:24-alpine
WORKDIR /app
COPY package.json *.js ./
RUN mkdir data && chown node data
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO /dev/null "http://127.0.0.1:${PORT:-3000}/health" || exit 1
USER node
CMD ["node", "server.js"]
