#!/usr/bin/env python3
"""os324: ask in plain English, get a C program for the CSE 324 OS lab written to a file.

Example:
    os324 write FCFS scheduling in C on the desktop in a.c
    os324 now make it round robin with quantum 4
"""
import json
import os
import re
import subprocess
import sys
import urllib.error
import urllib.request
from getpass import getpass

API_URL = "https://api.groq.com/openai/v1/chat/completions"
MODEL = os.environ.get("OS324_MODEL", "llama-3.3-70b-versatile")
HOME = os.path.expanduser("~")
CONFIG_DIR = os.path.join(HOME, ".config", "os324")
KEY_FILE = os.path.join(CONFIG_DIR, "key")
HISTORY_FILE = os.path.join(CONFIG_DIR, "history.json")
MAX_HISTORY = 6
DIR_WORDS = {
    "desktop": "Desktop", "documents": "Documents", "downloads": "Downloads",
    "home": "", "here": None, "current": None,
}

KNOWLEDGE = r'''__KNOWLEDGE__'''

PATH_RULES = """
Your reply has exactly two parts:
1. First line: PATH: <file path>. Use the place and file name the user asked for.
   Words like "desktop" mean ~/Desktop, "documents" ~/Documents, "home" ~, "here" the current folder (.).
   If no file name is given, choose the course name (fcfs.c, sjf.c, priority.c, rr.c, srtf.c, bankers.c,
   detect.c, fifo.c, lru.c, optimal.c, paging.c). If no place is given, use the current folder.
   If the user asks to change the previous program and names no file, reuse the previous path.
2. Then the complete C program in one ```c fenced block. Nothing else.
"""


def load_key():
    key = os.environ.get("GROQ_API_KEY", "").strip()
    if key:
        return key
    if os.path.exists(KEY_FILE):
        with open(KEY_FILE) as f:
            return f.read().strip()
    key = getpass("Groq API key (saved to ~/.config/os324/key): ").strip()
    if not key:
        sys.exit("No key given.")
    os.makedirs(CONFIG_DIR, mode=0o700, exist_ok=True)
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(KEY_FILE, flags, 0o600), "w") as f:
        f.write(key)
    return key


def load_history():
    try:
        with open(HISTORY_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def save_history(history):
    os.makedirs(CONFIG_DIR, exist_ok=True)
    with open(HISTORY_FILE, "w") as f:
        json.dump(history[-MAX_HISTORY:], f)


def ask(key, messages):
    body = json.dumps({"model": MODEL, "messages": messages, "temperature": 0.1}).encode()
    req = urllib.request.Request(API_URL, data=body, headers={
        "Authorization": "Bearer " + key,
        "Content-Type": "application/json",
        "User-Agent": "os324",
    })
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)["choices"][0]["message"]["content"]
    except urllib.error.HTTPError as e:
        if e.code == 401:
            sys.exit("The Groq key was rejected. Delete ~/.config/os324/key and run again.")
        if e.code == 429:
            sys.exit("Groq rate limit reached. Wait a minute and try again.")
        sys.exit("Groq error %d: %s" % (e.code, e.read().decode(errors="replace")[:300]))
    except urllib.error.URLError as e:
        sys.exit("Could not reach Groq (check the internet connection): %s" % e.reason)


def parse_reply(text):
    """Returns (path or None, code)."""
    m = re.search(r"^\s*PATH:\s*(.+?)\s*$", text, re.M)
    path = m.group(1).strip().strip("`'\"") if m else None
    block = re.search(r"```[a-zA-Z]*\n(.*?)```", text, re.S)
    code = block.group(1) if block else re.sub(r"^\s*PATH:.*$", "", text, flags=re.M)
    return path, code.strip() + "\n"


def resolve_path(path, default="a.c"):
    path = (path or default).strip()
    words = path.replace("\\", "/").split("/")
    if len(words) > 1 and words[0].lower() in DIR_WORDS and DIR_WORDS[words[0].lower()] is not None:
        path = os.path.join(HOME, DIR_WORDS[words[0].lower()], *words[1:])
    path = os.path.abspath(os.path.expanduser(path))
    if not path.endswith(".c"):
        path += ".c"
    return path


def is_allowed(path):
    """Only plain .c files under home or the current folder; no hidden, bin or PATH folders, no symlinks."""
    real = os.path.realpath(path)
    if not re.fullmatch(r"[A-Za-z0-9_-]+\.c", os.path.basename(real)) or os.path.islink(path):
        return False
    exe = os.path.splitext(real)[0]
    if os.path.lexists(exe) and not (os.path.isfile(exe) and os.path.isfile(real)):
        return False
    bases = [os.path.realpath(os.getcwd()), os.path.realpath(HOME)]
    if not any(real.startswith(b + os.sep) for b in bases):
        return False
    folder = os.path.dirname(real)
    for part in folder.split(os.sep):
        name = part.casefold().rstrip(". ")
        if part.startswith(".") or name in ("bin", "sbin"):
            return False
    path_dirs = {os.path.normcase(os.path.realpath(d)) for d in os.environ.get("PATH", "").split(os.pathsep) if d}
    return os.path.normcase(folder) not in path_dirs and not os.path.islink(exe)


def compile_c(path):
    path = os.path.realpath(path)
    exe = os.path.splitext(path)[0]
    try:
        r = subprocess.run(["gcc", path, "-o", exe], capture_output=True, text=True)
    except FileNotFoundError:
        return None, "gcc not found (install it: sudo apt install build-essential)"
    return r.returncode == 0, r.stderr.strip()


def main():
    request = " ".join(sys.argv[1:]).strip()
    if not request or request in ("-h", "--help"):
        print(__doc__.strip())
        print("\nos324 --reset   forget the previous programs")
        return
    if request == "--reset":
        save_history([])
        print("History cleared.")
        return

    key = load_key()
    history = load_history()
    system = KNOWLEDGE + "\n\n" + PATH_RULES
    messages = [{"role": "system", "content": system}]
    messages += [{"role": h["role"], "content": h["content"]} for h in history]
    messages.append({"role": "user", "content": request + "\n(Current folder: %s)" % os.getcwd()})

    reply = ask(key, messages)
    path, code = parse_reply(reply)
    last_path = next((h.get("path") for h in reversed(history) if h.get("path")), None)
    path = resolve_path(path or last_path)
    if not is_allowed(path):
        sys.exit("Refusing to write %s: choose a place inside your home or current folder "
                 "(not a hidden or bin folder)." % path)

    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as f:
        f.write(code)

    ok, err = compile_c(path)
    if ok is False:
        messages.append({"role": "assistant", "content": reply})
        messages.append({"role": "user", "content": "gcc failed:\n" + err[:2000] + "\nReply again in the same format with the fixed program."})
        reply = ask(key, messages)
        _, code = parse_reply(reply)
        with open(path, "w") as f:
            f.write(code)
        ok, err = compile_c(path)

    history += [
        {"role": "user", "content": request},
        {"role": "assistant", "content": "PATH: %s\n```c\n%s```" % (path, code), "path": path},
    ]
    save_history([{k: v for k, v in h.items()} for h in history])

    if ok:
        print("✓ %s written and compiled. Run: %s" % (path, path[:-2]))
    elif ok is None:
        print("✓ %s written. %s" % (path, err))
    else:
        print("✓ %s written, but gcc still reports:\n%s" % (path, err))


if __name__ == "__main__":
    main()
