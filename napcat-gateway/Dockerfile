FROM node:22-alpine

WORKDIR /app

COPY napcat-gateway/server.mjs ./server.mjs

ENV PORT=3008
EXPOSE 3008

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3008/health >/dev/null || exit 1

CMD ["node", "server.mjs"]
