FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8787
ENV TERA_CLOUD_DATA=/data

COPY package.json ./
COPY server.mjs ./
COPY public ./public

RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "server.mjs"]
