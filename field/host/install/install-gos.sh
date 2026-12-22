#!/bin/sh
# Runs on GOS with sudo, started by install.mjs. Installs the X5 helper, then wakes the X5 and records about 10 seconds.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run this with sudo.'; exit 1; }
ip -br -4 addr | grep -q '10\.21\.31\.104/' || { echo 'STOP: this is not GOS.'; exit 1; }
cd /home/user/x5-stage
[ "$(lsusb -d 0bda:c820 | wc -l)" = 1 ] || { echo 'STOP: the TP-Link adapter was not found.'; exit 1; }
grep -Eq '^ssh-ed25519 [A-Za-z0-9+/=]+ field-x5$' x5_helper.pub || { echo 'STOP: the key from NOS is missing.'; exit 1; }
visudo -cf robot360-x5.sudoers
echo '1. Installing'
id robot360-x5 >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/robot360-x5 --shell /bin/sh --groups bluetooth robot360-x5
install -d -m 755 /opt/robot360-x5 /opt/robot360-x5/lib
install -m 755 robot360-x5 /opt/robot360-x5/; install -m 644 x5ble.py /opt/robot360-x5/
cp -r lib/. /opt/robot360-x5/lib/; chown -R root:root /opt/robot360-x5; chmod -R u=rwX,go=rX /opt/robot360-x5; chmod 755 /opt/robot360-x5/robot360-x5
install -m 755 robot360-x5-wake robot360-x5-wifi /usr/local/sbin/
install -m 440 robot360-x5.sudoers /etc/sudoers.d/robot360-x5
[ -f robot360-x5.json ] && install -m 640 -o root -g robot360-x5 robot360-x5.json /etc/robot360-x5.json && rm -f robot360-x5.json
[ -f /etc/robot360-x5.json ]
[ ! -f robot360-x5-wifi.json ] || { install -m 600 -o root -g root robot360-x5-wifi.json /etc/robot360-x5-wifi.json; rm -f robot360-x5-wifi.json; }
install -d -m 700 -o robot360-x5 -g robot360-x5 /var/lib/robot360-x5/.ssh
{ printf 'restrict,from="10.21.31.106",command="/opt/robot360-x5/robot360-x5" '; cat x5_helper.pub; } > /var/lib/robot360-x5/.ssh/authorized_keys
chown robot360-x5:robot360-x5 /var/lib/robot360-x5/.ssh/authorized_keys; chmod 600 /var/lib/robot360-x5/.ssh/authorized_keys
echo '2. Testing the X5: wake, 10 seconds of recording, stop. This can take 3 minutes.'
timeout 5 btmgmt advinfo </dev/tty 2>/dev/null | grep -i 'instances list' || true
cd /
runuser -u robot360-x5 -- /usr/bin/python3 -I - < /home/user/x5-stage/test-x5.py > /home/user/x5-stage/test.log 2>&1 || true
chmod 644 /home/user/x5-stage/test.log; cat /home/user/x5-stage/test.log
timeout 5 btmgmt advinfo </dev/tty 2>/dev/null | grep -i 'instances list' | tee -a /home/user/x5-stage/test.log || true
echo GOS-OK
