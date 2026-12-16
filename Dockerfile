FROM node:24-alpine
WORKDIR /app
COPY package.json *.js ./
RUN mkdir data && chown node data
USER node
CMD ["node", "server.js"]
