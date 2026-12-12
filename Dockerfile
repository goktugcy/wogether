FROM rust:1.100-bookworm AS build
WORKDIR /build
COPY Cargo.toml Cargo.lock build.rs ./
COPY crates ./crates
COPY src ./src
COPY examples ./examples
COPY database ./database
COPY resources/views ./resources/views
COPY resources/images ./resources/images
RUN cargo build --release --locked --bin wogether \
    && install -D -s target/release/wogether /out/wogether \
    && cargo clean

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && find /var/lib/apt/lists -type f -delete \
    && groupadd --system --gid 10001 watch \
    && useradd --system --uid 10001 --gid watch --home-dir /app watch \
    && install -d -o watch -g watch -m 0700 /app/storage/app
WORKDIR /app
COPY --from=build /out/wogether /usr/local/bin/wogether
COPY public/wogether.svg /app/public/wogether.svg
COPY resources/views/admin /app/resources/views/admin
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/watch-entrypoint
COPY --chmod=0755 docker/healthcheck.sh /usr/local/bin/watch-healthcheck
ENV APP_NAME=Wogether APP_ENV=production APP_DEBUG=false APP_URL=http://127.0.0.1:8000 \
    SERVER_HOST=0.0.0.0 SERVER_PORT=8000 SERVER_SHUTDOWN_TIMEOUT=10 \
    DB_CONNECTION=sqlite DATABASE_URL="sqlite:///app/storage/app/watch.sqlite?mode=rwc" \
    SESSION_DRIVER=memory CACHE_STORE=memory QUEUE_CONNECTION=sync \
    LOG_CHANNEL=stderr LOG_FORMAT=json LOG_LEVEL=info
USER watch
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=4s --start-period=10s CMD ["/usr/local/bin/watch-healthcheck"]
ENTRYPOINT ["/usr/local/bin/watch-entrypoint"]
CMD ["serve"]
