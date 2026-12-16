#!/usr/bin/env bash
set -euo pipefail

bot_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$bot_root"
umask 077
mkdir -p data

bot_running() {
  [[ -f data/process.pid ]] || return 1
  read -r bot_pid < data/process.pid
  [[ "$bot_pid" =~ ^[0-9]+$ && -r "/proc/$bot_pid/cmdline" ]] || return 1
  local -a arguments=()
  mapfile -d '' -t arguments < "/proc/$bot_pid/cmdline" || return 1
  case "${arguments[1]:-}" in
    "$bot_root/dist/index.js") ;;
    "$bot_root/scripts/o2switch.sh"|scripts/o2switch.sh|./scripts/o2switch.sh)
      [[ "${arguments[2]:-run}" == run && "$(readlink "/proc/$bot_pid/cwd")" == "$bot_root" ]] || return 1
      ;;
    *) return 1 ;;
  esac
  kill -0 "$bot_pid" 2>/dev/null
}

case "${1:-run}" in
  pause)
    touch data/paused
    if bot_running; then kill -TERM "$bot_pid" 2>/dev/null || true; fi
    for attempt in {1..60}; do
      if ! bot_running; then break; fi
      sleep 0.5
    done
    if bot_running; then
      printf 'The bot is still finishing a request. Wait for status to show paused before updating files.\n' >&2
      exit 1
    fi
    printf 'Bot paused. Resume with: bash scripts/o2switch.sh resume\n'
    exit 0
    ;;
  resume)
    rm -f data/paused
    printf 'Bot enabled. Your cPanel cron job will start it within one minute.\n'
    exit 0
    ;;
  status)
    if bot_running; then printf 'Bot process is running (PID %s).\n' "$bot_pid";
    elif [[ -f data/paused ]]; then printf 'Bot is paused.\n';
    else printf 'Bot is stopped. Check data/bot.log and your cPanel cron job.\n'; fi
    exit 0
    ;;
  run) ;;
  *) printf 'Usage: bash scripts/o2switch.sh [run|pause|resume|status]\n' >&2; exit 1 ;;
esac

[[ ! -f data/paused ]] || exit 0
command -v flock >/dev/null || { printf 'This launcher needs Linux flock (available on o2switch).\n' >&2; exit 1; }
exec 9>data/process.lock
flock -n 9 || exit 0
[[ ! -f data/paused ]] || exit 0

exec >>data/bot.log 2>&1
bot_node="${BOT_NODE_BIN:-/opt/alt/alt-nodejs24/root/usr/bin/node}"
if [[ ! -x "$bot_node" && -z "${BOT_NODE_BIN:-}" ]]; then
  bot_node=/opt/alt/alt-nodejs22/root/usr/bin/node
fi
[[ -x "$bot_node" ]] || { printf 'Node.js 22.12+ is missing. Set BOT_NODE_BIN to its executable.\n' >&2; exit 1; }
[[ -f dist/index.js ]] || { printf 'Build the bot first: npm ci && npm run build\n' >&2; exit 1; }
printf '%s\n' "$$" > data/process.pid
[[ ! -f data/paused ]] || exit 0
# exec keeps this PID and the flock descriptor, including across SSH disconnects under cron.
exec "$bot_node" "$bot_root/dist/index.js"
