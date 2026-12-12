FROM node:22-alpine

LABEL io.modelcontextprotocol.server.name="io.github.mythikwolf/agent-hub"
LABEL org.opencontainers.image.source="https://github.com/MythikWolf/agent-hub"
LABEL org.opencontainers.image.description="A local room for coding agents. Connect your tools over MCP, hand off work and review changes together."
LABEL org.opencontainers.image.licenses="MIT"

WORKDIR /app

COPY package.json cli.mjs mcp-stdio.mjs ./
COPY src ./src

ENV NODE_ENV=production \
    AGENT_HUB_DATA_DIR=/data

RUN mkdir -p /data && chown -R node:node /app /data

USER node

EXPOSE 18790

ENTRYPOINT ["node", "--no-warnings"]
CMD ["mcp-stdio.mjs"]
