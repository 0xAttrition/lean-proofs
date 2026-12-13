# The backend (server/) as Railway runs it: Node, no dependencies. It imports web/src (market.js, pkg.js) and reads
# checker/envs.json and checker/standards.json. Build from the repository root.
# Supply runtime credentials separately. Do not bake them into the image.
# Store the API's receipt identity on a durable volume. The API has no authority to sign awards.
FROM node:22-slim
WORKDIR /app
COPY server ./server
COPY web/src ./web/src
COPY checker/common.mjs ./checker/common.mjs
COPY checker/envs.json ./checker/envs.json
COPY checker/standards.json ./checker/standards.json
ENV NODE_ENV=production
CMD ["node", "server/index.mjs"]
