#!/usr/bin/env sh
# Updates KLI worker dot status AND live agy conversationId <-> tmux window/pane mapping
# from agy lifecycle hooks (SessionStart, PreInvocation, PreToolUse, Stop)
STATUS="$1"
SESSION="$KLI_SESSION_NAME"
WINDOW_ID=""
WINDOW_INDEX=""
PANE_ID=""

if [ -n "$TMUX" ]; then
  TMUX_INFO=$(tmux display-message -p '#S	#{window_id}	#{window_index}	#{pane_id}' 2>/dev/null)
  if [ -n "$TMUX_INFO" ]; then
    OLD_IFS="$IFS"
    IFS='	'
    set -- $TMUX_INFO
    IFS="$OLD_IFS"
    [ -z "$SESSION" ] && SESSION="$1"
    WINDOW_ID="$2"
    WINDOW_INDEX="$3"
    PANE_ID="$4"
  fi
fi

[ -z "$SESSION" ] && exit 0

# Extract conversationId from hook JSON payload on stdin (if piped, non-tty)
CONV_ID=""
if [ ! -t 0 ]; then
  PAYLOAD=$(cat 2>/dev/null)
  CONV_ID=$(printf '%s' "$PAYLOAD" | sed -n 's/.*"conversationId"[[:space:]]*:[[:space:]]*"\([0-9a-fA-F-]\{36\}\)".*/\1/p' | head -n 1)
fi

case "$SESSION" in
  kli_*)
    JSON="{\"status\":\"${STATUS}\",\"source\":\"hook\""
    [ -n "$CONV_ID" ] && JSON="${JSON},\"conversationId\":\"${CONV_ID}\""
    [ -n "$WINDOW_ID" ] && JSON="${JSON},\"windowId\":\"${WINDOW_ID}\""
    [ -n "$WINDOW_INDEX" ] && JSON="${JSON},\"windowIndex\":${WINDOW_INDEX}"
    [ -n "$PANE_ID" ] && JSON="${JSON},\"paneId\":\"${PANE_ID}\""
    JSON="${JSON}}"
    curl -s --max-time 1 -X POST "http://127.0.0.1:${KLI_PORT:-3001}/api/sessions/${SESSION}/status" \
      -H "Content-Type: application/json" \
      -d "$JSON" >/dev/null 2>&1 &
    ;;
esac
exit 0
