#!/bin/sh
# Runs schema.sql + the scenario test on a scratch database.
# Usage: tests/db/run.sh "postgresql://postgres@127.0.0.1:54329/postgres"
set -e
URL="$1"; DIR="$(cd "$(dirname "$0")" && pwd)"
psql "$URL" -q -v ON_ERROR_STOP=1 -c "drop database if exists hisaab_test" -c "create database hisaab_test"
T="$(echo "$URL" | sed 's#/[^/]*$#/hisaab_test#')"
psql "$T" -q -v ON_ERROR_STOP=1 -f "$DIR/stub-auth.sql" -f "$DIR/../../supabase/schema.sql"
psql "$T" -q -v ON_ERROR_STOP=1 -f "$DIR/scenario.sql"
psql "$T" -q -v ON_ERROR_STOP=1 -f "$DIR/../../supabase/schema.sql"   # safe to run twice
echo "Database tests passed"
