#!/usr/bin/env bash
set -euo pipefail

echo "=== Universal Testing Agent: iOS Environment Verification ==="

OS="$(uname -s)"
if [[ "$OS" != "Darwin" ]]; then
  echo "[-] Not running on macOS (detected: $OS). Native iOS simulator verification requires macOS."
  echo "    Linux/CI environments use the mock IDB client contract suite: pnpm --filter @uta/adapter-ios test"
  exit 0
fi

echo "[+] macOS detected: $(sw_vers -productVersion)"

# Check Xcode and xcrun
if ! command -v xcrun &> /dev/null; then
  echo "[-] xcrun not found. Ensure Xcode and Command Line Tools are installed."
  exit 1
fi
echo "[+] xcrun available: $(xcrun --version | head -n 1)"

# Check idb binary
if ! command -v idb &> /dev/null; then
  echo "[!] 'idb' CLI not in PATH. Please install Facebook IDB: brew tap facebook/fb && brew install idb-companion && pip install fb-idb"
else
  echo "[+] idb binary found: $(which idb)"
fi

# List available simulators
echo "[*] Querying iOS simulators via simctl..."
xcrun simctl list devices available -j || true

echo "=== iOS Environment Verification Completed ==="

