#!/bin/bash
# Prepares NOS the way field/README.md describes for a new M20, with the Field version in /tmp/field-src.
# This is the state that the real installer expects to find. It uses the repository's own files for all of it.
set -eu
SRC=/tmp/field-src APP=/opt/robot360-field HOME_F=/var/lib/robot360-field MEDIA=/var/opt/robot/data/robot360-field
useradd --system --create-home --home-dir $HOME_F --shell /usr/sbin/nologin robot360-field
chmod 700 $HOME_F
install -d -m 755 $APP $APP/bin $APP/field/host $APP/workshop/lib $APP/workshop/capture
install -m 755 /opt/node/bin/node $APP/bin/node
(cd $SRC && install -m 644 field/*.mjs field/*.js field/*.css field/*.html $APP/field/ \
  && install -m 644 $(find field/host -maxdepth 1 -type f) $APP/field/host/ \
  && install -m 644 workshop/capture/mapping.mjs $APP/workshop/capture/ \
  && install -m 644 workshop/lib/{bag,navlog,robotproto}.mjs $APP/workshop/lib/)
install -m 755 $SRC/field/host/robot360-field-map $SRC/field/host/robot360-field-tools /usr/local/sbin/
visudo -cqf $SRC/field/host/robot360-field.sudoers
install -m 440 $SRC/field/host/robot360-field.sudoers /etc/sudoers.d/robot360-field
install -m 644 $SRC/field/host/robot360-field.service /etc/systemd/system/
printf 'FIELD_ADDRESS=10.21.31.106\nFIELD_ALT_ADDRESS=10.21.41.1,192.168.77.10\nFIELD_LOGIN=robot\nFIELD_AI=10.21.31.104:8091\n' > /etc/robot360-field.conf
install -d -m 755 $MEDIA $MEDIA/tracks
install -d -m 755 -o robot360-field -g robot360-field $MEDIA/cameras
install -d -o user -g user /home/user/robot360_bags /home/user/robot360_cams
install -d -m 700 -o robot360-field -g robot360-field $HOME_F/.robot360-field
printf '{"front":"rtsp://10.21.31.103:8554/video1","rear":"rtsp://10.21.31.103:8554/video2"}\n' > $HOME_F/.robot360-field/camera.json
chown robot360-field:robot360-field $HOME_F/.robot360-field/camera.json; chmod 600 $HOME_F/.robot360-field/camera.json
runuser -u robot360-field -- env HOME=$HOME_F python3 $APP/field/host/issue-local.py 10.21.31.106 10.21.41.1 192.168.77.10
systemctl daemon-reload
systemctl enable --quiet --now robot360-field
