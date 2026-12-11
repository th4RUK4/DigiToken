# ==============================================================================
# DigiToken Production Dockerfile
# Base: Node.js 20 on Alpine Linux (minimal, secure attack surface)
# Standards: Zero-dependency runtime, reproducible builds, non-root execution
# ==============================================================================

FROM node:20-alpine

# Set working directory inside container
WORKDIR /app

# Set default production environment variables
ENV NODE_ENV=production \
    PORT=3000

# Install dependencies if present (reproducible build)
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts || true

# Pre-create data directory with correct non-root user permissions
RUN mkdir -p /app/data && chown -R node:node /app

# Copy application source files with non-root ownership
COPY --chown=node:node . .

# Ensure data directory has write permissions for persistence
RUN chown -R node:node /app/data

# Run container as non-root user
USER node

# Expose server HTTP port
EXPOSE 3000

# Container healthcheck targeting the health probe endpoint
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/api/health || exit 1

# Start the application
CMD ["node", "server.js"]
