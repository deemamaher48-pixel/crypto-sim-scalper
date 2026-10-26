#!/bin/bash
# MT5 self-healing watchdog: if snapshot.json stops updating for 30s, restart MT5 and the relay.
FILES="/home/mt5/.wine/drive_c/users/mt5/AppData/Roaming/MetaQuotes/Terminal/Common/Files"
TERM_EXE=$(find /home/mt5/.wine/drive_c/ -name terminal64.exe 2>/dev/null | head -n 1)
while true; do
  SNAP="$FILES/snapshot.json"
  NOW=$(date +%s)
  MT=$(stat -c %Y "$SNAP" 2>/dev/null || echo 0)
  if [ $((NOW - MT)) -gt 30 ]; then
    echo "$(date) MT5 frozen ($((NOW - MT))s) - restarting"
    pkill -f terminal64.exe; sleep 3
    DISPLAY=:0 nohup wine "$TERM_EXE" >/dev/null 2>&1 &
    sleep 60
    systemctl restart mt5-relay 2>/dev/null
  fi
  sleep 10
done
