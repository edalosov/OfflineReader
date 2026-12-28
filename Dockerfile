FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
ENV DATA_DIR=/data
VOLUME /data
EXPOSE 3000
CMD ["node", "bin/local.mjs"]
