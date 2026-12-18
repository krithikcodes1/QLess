FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
COPY client/package.json ./client/
COPY server/package.json ./server/
COPY shared/package.json ./shared/
RUN npm ci
COPY tsconfig.json ./
COPY shared ./shared
COPY client ./client
COPY server ./server
RUN npm run build
ENV NODE_ENV=production PORT=4000
USER node
EXPOSE 4000
CMD ["node", "--import", "tsx", "server/src/main.ts"]
