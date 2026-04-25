#!/usr/bin/env sh
set -eu

HOSTS_FILE="/etc/hosts"
ENTRY="0.0.0.0 blacklist2.teamspeak.com"

if grep -Fq "$ENTRY" "$HOSTS_FILE"; then
  echo "hosts entry already exists: $ENTRY"
  exit 0
fi

printf "\n%s\n" "$ENTRY" >> "$HOSTS_FILE"
echo "added hosts entry: $ENTRY"
