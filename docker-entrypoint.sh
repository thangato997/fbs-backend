#!/bin/sh
set -eu

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "[entrypoint] Running database migrations..."
  ./node_modules/.bin/sequelize-cli db:migrate --options-path .sequelizerc.cjs
fi

echo "[entrypoint] Starting FBS backend..."
exec "$@"
