#!/bin/sh
# What may go in and out: pictures from the camera, questions to the decision model, phones to the page, Field to its answer. Nothing else.
set -eu
rm -f /tmp/ready
t=iptables; $t -S >/dev/null 2>&1 || t=iptables-legacy
$t -P OUTPUT DROP; $t -P INPUT DROP; $t -P FORWARD DROP; $t -F OUTPUT; $t -F INPUT
for c in OUTPUT INPUT; do $t -A $c -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT; done
$t -A OUTPUT -o lo -j ACCEPT; $t -A INPUT -i lo -j ACCEPT
$t -A OUTPUT -p tcp -d "$CAMERA" --dport 8554 -j ACCEPT
$t -A OUTPUT -p tcp -d "$MODEL" --dport 9931 -j ACCEPT
$t -A INPUT -p tcp --dport 8080 -j ACCEPT
$t -A INPUT -p tcp -s "$FIELD" --dport 8091 -j ACCEPT
if ip6tables -S >/dev/null 2>&1; then ip6tables -P OUTPUT DROP; ip6tables -P INPUT DROP; fi
$t -S; touch /tmp/ready
trap 'exit 0' TERM INT
while :; do sleep 3600 & wait $!; done
