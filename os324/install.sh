#!/bin/sh
# Installs os324 for the current user on Ubuntu.
set -e
mkdir -p "$HOME/.local/bin"
cp "$(dirname "$0")/os324.py" "$HOME/.local/bin/os324"
chmod +x "$HOME/.local/bin/os324"
command -v gcc >/dev/null || echo "gcc is missing: run  sudo apt install build-essential"
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.bashrc"
     echo "Open a new terminal (or run: source ~/.bashrc) before using os324." ;;
esac
echo "Installed. Try:  os324 write FCFS scheduling in C on the desktop in a.c"
