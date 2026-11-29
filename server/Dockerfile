FROM node:24.18.0-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server.js ./
RUN mkdir /data && chown node:node /data
ENV HOST=0.0.0.0 PORT=8787 DATA_DIR=/data NODE_ENV=production
USER node
VOLUME /data
EXPOSE 8787
CMD ["node", "server.js"]
