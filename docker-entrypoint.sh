#!/bin/sh
set -eu

wait_for_db() {
  host="${DB_HOST:-localhost}"
  port="${DB_PORT:-3306}"
  max_attempts="${DB_WAIT_MAX_ATTEMPTS:-30}"
  echo "[entrypoint] Waiting for MySQL TCP at ${host}:${port}..."
  node -e '
    const net = require("node:net");
    const host = process.env.DB_HOST || "localhost";
    const port = Number(process.env.DB_PORT || 3306);
    const parsedMax = Number(process.env.DB_WAIT_MAX_ATTEMPTS);
    const maxAttempts = Number.isInteger(parsedMax) && parsedMax > 0 ? parsedMax : 30;
    let attempt = 0;

    function tryConnect() {
      attempt += 1;
      let settled = false;
      const socket = net.connect({ host, port });
      socket.setTimeout(1000);
      socket.once("connect", () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        process.exit(0);
      });
      const retry = () => {
        if (settled) return;
        settled = true;
        socket.destroy();
        if (attempt >= maxAttempts) {
          console.error(`[entrypoint] MySQL TCP ${host}:${port} not reachable after ${maxAttempts} attempts`);
          process.exit(1);
        }
        setTimeout(tryConnect, 1000);
      };
      socket.once("timeout", retry);
      socket.once("error", retry);
    }

    tryConnect();
  '
}

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  wait_for_db
  echo "[entrypoint] Running database migrations..."
  ./node_modules/.bin/sequelize-cli db:migrate --options-path .sequelizerc.cjs
fi

echo "[entrypoint] Starting FBS backend..."
exec "$@"
