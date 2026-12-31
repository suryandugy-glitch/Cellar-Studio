#!/usr/bin/env sh
# Cellar Relay — Android Termux Installer & Background Runner
# Zero npm dependencies required.
set -eu

PORT="${PORT:-4173}"
ACTION="${1:-start}"

if ! command -v node >/dev/null 2>&1; then
  echo "Installing Node.js and Git in Termux..."
  pkg update -y && pkg install -y git nodejs
fi

DIR="${CELLAR_RELAY_DIR:-$HOME/Cellar-Relay}"
if [ ! -d "$DIR" ]; then
  echo "Cloning Cellar Relay..."
  git clone https://github.com/suryandugy-glitch/Cellar-Relay.git "$DIR"
fi

cd "$DIR"
case "$ACTION" in
  start)
    node scripts/relay-bg.mjs start --port "$PORT"
    echo ""
    echo "Cellar Relay is running in the background!"
    echo "Open in Chrome/Brave on Android: http://127.0.0.1:$PORT/relay-app.html"
    echo "Tip: Use Chrome menu -> Install app for standalone icon + Share Target."
    ;;
  stop)
    node scripts/relay-bg.mjs stop
    ;;
  status)
    node scripts/relay-bg.mjs status
    ;;
  logs)
    node scripts/relay-bg.mjs logs
    ;;
  *)
    echo "Usage: sh cellar-relay-android.sh [start|stop|status|logs]"
    exit 1
    ;;
esac
