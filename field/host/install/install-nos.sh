#!/bin/sh
# Runs on NOS with sudo, started by install.mjs. Backs up Field, installs the staged version and checks that it answers.
# It refuses while something is recording or mapping, or while Field runs a route. It cannot see a controller route.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run this with sudo.'; exit 1; }
ip -br -4 addr | grep -q '10\.21\.31\.106/' || { echo 'STOP: this is not NOS.'; exit 1; }
cd /
SRC=/home/user/field-stage; APP=/opt/robot360-field; HOME_F=/var/lib/robot360-field; CONF=$HOME_F/.robot360-field
AS="runuser -u robot360-field --"
DROP=/etc/systemd/system/robot360-field.service.d/restart.conf
LIDAR=/usr/local/sbin/robot360-lidar; LIDAR_RULE=/etc/sudoers.d/robot360-lidar
echo '1. Checking that the robot computer is idle'
if pgrep -af 'ros2 bag|rosbag2|ffmpeg|drmap (start|mapping)|[s]lam_mapping'; then echo 'STOP: something is recording or mapping, or a live camera preview is open in Field. Close Live, wait 20 seconds and start again. Nothing was changed.'; exit 1; fi
for u in mapping.service robot360-path.service; do if systemctl is-active --quiet $u; then echo "STOP: $u is running. Nothing was changed."; exit 1; fi; done
if find /var/opt/robot/data/robot360-field/cameras -name '*.part' -mmin -2 | grep -q .; then echo 'STOP: a camera is recording. Nothing was changed.'; exit 1; fi
$AS $APP/bin/node -e '
const fs=require("fs"),d=process.argv[1];const rd=f=>{try{return JSON.parse(fs.readFileSync(d+"/"+f,"utf8"))}catch(e){if(e.code==="ENOENT")return null;throw e}};
const s=rd("session.json");if(s&&!s.released&&!(s.saved&&s.saved.name)){console.log("STOP: a mapping walk in Field is not finished. Nothing was changed.");process.exit(1)}
let names=[];try{names=fs.readdirSync(d+"/runs").filter(n=>n.endsWith(".json")).map(n=>"runs/"+n)}catch(e){if(e.code!=="ENOENT")throw e}
if([...names,"route-run.json"].some(n=>["starting","running","stopping"].includes((rd(n)||{}).status))){console.log("STOP: Field is running a route or a capture. Nothing was changed.");process.exit(1)}
console.log("   idle")' "$CONF"
echo '2. Saving the current version'
BK=$(mktemp -d /var/backups/field-before-install-XXXXXXXX); chmod 700 "$BK"
cp -a $APP/field $APP/workshop "$BK"/; cp -a /etc/robot360-field.conf "$BK"/; cp -a "$CONF" "$BK"/private-config
[ ! -f $DROP ] || cp -a $DROP "$BK"/restart.conf
[ ! -f $LIDAR ] || cp -a $LIDAR "$BK"/lidar
[ ! -f $LIDAR_RULE ] || cp -a $LIDAR_RULE "$BK"/lidar.sudoers
diff -r $APP/field "$BK/field"; diff -r $APP/workshop "$BK/workshop"
cat > "$BK/rollback.sh" <<RB
#!/bin/sh
# Puts back the Field version from before this install. Recordings, maps and settings are not touched.
set -eu
[ "\$(id -u)" = 0 ] || { echo 'Run this with sudo.'; exit 1; }
rm -f $CONF/x5.json
[ ! -f $BK/private-config/x5.json ] || cp -a $BK/private-config/x5.json $CONF/x5.json
rm -rf $APP/field.back $APP/workshop.back
cp -a $BK/field $APP/field.back; cp -a $BK/workshop $APP/workshop.back
rm -rf $APP/field $APP/workshop; mv $APP/field.back $APP/field; mv $APP/workshop.back $APP/workshop
rm -f $DROP; [ ! -f $BK/restart.conf ] || cp -a $BK/restart.conf $DROP
rm -f $LIDAR_RULE $LIDAR
[ ! -f $BK/lidar ] || cp -a $BK/lidar $LIDAR
[ ! -f $BK/lidar.sudoers ] || cp -a $BK/lidar.sudoers $LIDAR_RULE
systemctl daemon-reload
systemctl restart robot360-field; sleep 5; systemctl is-active robot360-field
RB
chmod 700 "$BK/rollback.sh"; echo "   saved in $BK"
echo '3. Preparing the X5 link'
$AS install -d -m 700 $HOME_F/.ssh
[ -f $HOME_F/.ssh/x5_helper ] || $AS ssh-keygen -q -t ed25519 -N '' -C field-x5 -f $HOME_F/.ssh/x5_helper
# The GOS host key comes from the laptop's own trusted record, not from the network.
grep -Eq '^10\.21\.31\.104 ssh-ed25519 [A-Za-z0-9+/=]+$' $SRC/gos_host_key || { echo 'STOP: the GOS host key is missing. Field was not changed.'; exit 1; }
install -m 600 -o robot360-field -g robot360-field $SRC/gos_host_key $HOME_F/.ssh/known_hosts
cat > "$CONF/x5.json.new" <<'JSON'
{
  "name": "Bluetooth",
  "canWake": true,
  "canRead": true,
  "command": [
    "/usr/bin/ssh", "-T", "-i", "/var/lib/robot360-field/.ssh/x5_helper",
    "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=3",
    "robot360-x5@10.21.31.104"
  ]
}
JSON
chown robot360-field:robot360-field "$CONF/x5.json.new"; chmod 600 "$CONF/x5.json.new"; mv "$CONF/x5.json.new" "$CONF/x5.json"
install -m 644 $HOME_F/.ssh/x5_helper.pub $SRC/x5_helper.pub
echo '4. Installing the new Field'
# Field may start this one program as root, without options. It only listens to the LiDAR.
if [ -f $SRC/field/host/robot360-lidar ]; then
  visudo -cqf $SRC/field/host/robot360-lidar.sudoers || { echo 'STOP: the rule for the LiDAR is not valid. Field was not changed.'; exit 1; }
  install -m 755 -o root -g root $SRC/field/host/robot360-lidar $LIDAR
  install -m 440 -o root -g root $SRC/field/host/robot360-lidar.sudoers $LIDAR_RULE
else rm -f $LIDAR_RULE $LIDAR; fi
rm -rf $APP/field.new $APP/workshop.new
cp -r $SRC/field $APP/field.new; cp -r $SRC/workshop $APP/workshop.new
chown -R root:root $APP/field.new $APP/workshop.new; chmod -R u=rwX,go=rX $APP/field.new $APP/workshop.new
rm -rf $APP/field $APP/workshop; mv $APP/field.new $APP/field; mv $APP/workshop.new $APP/workshop
# After a crash the robot walks on until Field is back and stops it
mkdir -p "$(dirname $DROP)"; printf '[Service]\nRestartSec=1\n' > $DROP; chmod 644 $DROP
systemctl daemon-reload
systemctl restart robot360-field
ok=no; for i in $(seq 20); do sleep 1
  [ "$(curl -sk -o /dev/null -w '%{http_code}' https://10.21.31.106:8388/)" = 200 ] && [ "$(curl -sk -o /dev/null -w '%{http_code}' https://10.21.31.106:8388/status)" = 401 ] && { ok=yes; break; }; done
if [ $ok != yes ]; then echo 'The new version did not answer. Putting the old one back.'; journalctl -u robot360-field --no-pager -n 20 -o cat; sh "$BK/rollback.sh"; exit 1; fi
echo "   Field answers and still asks for sign-in. To go back: sudo sh $BK/rollback.sh"
echo NOS-OK
