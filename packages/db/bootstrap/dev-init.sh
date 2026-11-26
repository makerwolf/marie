#!/bin/sh
# Runs once when the dev container initialises an empty data directory
# (mounted into /docker-entrypoint-initdb.d). DEV ONLY: every role gets the dev password.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres -f /bootstrap/roles.sql
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
ALTER ROLE marie_owner PASSWORD '$POSTGRES_PASSWORD';
ALTER ROLE marie_app PASSWORD '$POSTGRES_PASSWORD';
CREATE DATABASE marie OWNER marie_owner;
SQL
