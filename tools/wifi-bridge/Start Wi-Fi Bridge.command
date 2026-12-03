#!/bin/bash
# Double-click to start the CNC Studio Wi-Fi bridge. Leave this window open while you use your machine over Wi-Fi.
cd "$(dirname "$0")"
export PATH="$HOME/.bun/bin:$PATH"
if ! command -v bun >/dev/null 2>&1; then
  echo "First run: installing Bun (the small runtime the bridge uses)…"
  curl -fsSL https://bun.sh/install | bash || { echo "Couldn't install Bun. Check your internet connection and try again."; read -n1; exit 1; }
  export PATH="$HOME/.bun/bin:$PATH"
fi
exec bun cnc-studio-wifi-bridge.ts
