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
    if command -v termux-wake-lock >/dev/null 2>&1; then
      termux-wake-lock || true
    fi
    node scripts/relay-bg.mjs start --port "$PORT"
    echo ""
    echo "Cellar Relay is running in the background!"
    echo "Open in Chrome/Brave on Android: http://127.0.0.1:$PORT/relay-app.html"
    echo "Tip: Use Chrome menu -> Install app for standalone icon + offline Share Target."
    ;;
  stop)
    node scripts/relay-bg.mjs stop
    if command -v termux-wake-unlock >/dev/null 2>&1; then
      termux-wake-unlock || true
    fi
    ;;
  status)
    node scripts/relay-bg.mjs status
    ;;
  logs)
    node scripts/relay-bg.mjs logs
    ;;
  update)
    git pull --ff-only
    ;;
  test)
    npm test
    ;;
  *)
    echo "Usage: sh cellar-relay-android.sh [start|stop|status|logs|update|test]"
    exit 1
    ;;
esac
