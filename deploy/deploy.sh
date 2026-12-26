#!/usr/bin/env bash
# Update the API on the server with the last commit. Run on the laptop:
#   EBEX_VPS=user@host bash deploy/deploy.sh
# First time only: ~/ebexai/.env (GROQ_API_KEY) and ~/ebexai/tunnel/ must exist on the server.
set -euo pipefail
cd "$(dirname "$0")/.."
VPS="${EBEX_VPS:?Set EBEX_VPS=user@host}"

git diff --quiet HEAD -- server.js lib package.json package-lock.json deploy \
    || { echo "Commit the changes first."; exit 1; }

ssh "$VPS" 'mkdir -p ebexai/app'
git archive HEAD package.json package-lock.json server.js lib | ssh "$VPS" 'tar -x -C ebexai/app'
git show HEAD:deploy/Dockerfile | ssh "$VPS" 'cat > ebexai/app/Dockerfile'
git show HEAD:deploy/docker-compose.yml | ssh "$VPS" 'cat > ebexai/docker-compose.yml'

# The tunnel is started only after its config exists.
ssh "$VPS" 'cd ebexai && if sudo test -f tunnel/config.yml; then sudo docker compose up -d --build; else sudo docker compose up -d --build api; fi && sudo docker compose ps --format "table {{.Service}}\t{{.Status}}"'
