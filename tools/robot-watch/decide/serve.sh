#!/bin/sh
# The decision model is only loaded when a question comes, and leaves the memory an hour after the last one. When its server ends, the next question starts it again, after a pause that grows with each failure within 15 minutes.
export HOST="${HOST:-0.0.0.0}" MODEL="${MODEL:-/models/decision.gguf}"
n=5
while :; do
  perl -MIO::Socket::INET -e 'exit !IO::Socket::INET->new(LocalAddr => $ENV{HOST}, LocalPort => 9931, Listen => 5, ReuseAddr => 1)->accept'
  t=$(date +%s)
  llama-server --host "$HOST" --port 9931 --offline --no-ui -c 2048 -b 2048 -ub 2048 -t 2 -m "$MODEL" --sleep-idle-seconds 3600 "$@"
  [ $(($(date +%s) - t)) -gt 900 ] && n=5
  sleep $n; n=$((n < 300 ? n * 2 : 300))
done
