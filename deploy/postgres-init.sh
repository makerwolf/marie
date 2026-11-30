#!/bin/sh
# Runs once, when PostgreSQL initialises an empty data directory: roles, their passwords and the database.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres -f /bootstrap/roles.sql
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v owner_password="$MARIE_DB_OWNER_PASSWORD" -v app_password="$MARIE_DB_APP_PASSWORD" <<'SQL'
ALTER ROLE marie_owner PASSWORD :'owner_password';
ALTER ROLE marie_app PASSWORD :'app_password';
CREATE DATABASE marie OWNER marie_owner;
SQL
