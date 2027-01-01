#!/usr/bin/env bash
# 整合測試：一次性容器，結束後移除。用法：bash tests/run.sh（需已安裝 requirements-dev.txt）
set -uo pipefail
cd "$(dirname "$0")/.."
NAME=amw-ingest-test
trap 'docker rm -f $NAME >/dev/null 2>&1' EXIT
source tests/dev_db.sh $NAME 55440 || exit 1
python -m pytest -q -p no:cacheprovider tests
