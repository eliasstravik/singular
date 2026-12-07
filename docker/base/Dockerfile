# syntax=docker/dockerfile:1
# Singular's prebuilt base: what every app's box needs before its own code. Built by .github/workflows/base-image.yml
# on every merge to main and pushed to ghcr.io/eliasstravik/singular-base (:0.1, :main, :<commit>). An app's
# Dockerfile starts FROM it and only installs its own lockfile and copies its code.
#
# The build context holds singular.tgz: the framework packed from this commit. Installing it once warms npm's cache
# with every package Singular needs, so an app's `npm ci --prefer-offline` takes them from here instead of the network.
FROM node:24-bookworm-slim
LABEL org.opencontainers.image.source=https://github.com/eliasstravik/singular
LABEL org.opencontainers.image.description="Singular's base: Node 24, the plugin sandbox, the Postgres tools and npm's cache warmed with Singular"
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl git tini util-linux bubblewrap \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update && apt-get install -y --no-install-recommends postgresql-client-17 \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data && chmod 1777 /data
COPY singular.tgz /tmp/warm/singular.tgz
RUN cd /tmp/warm && echo '{"name":"warm","private":true}' > package.json \
 && npm install --ignore-scripts --omit=dev --no-audit --no-fund ./singular.tgz \
 && cd / && rm -rf /tmp/warm
