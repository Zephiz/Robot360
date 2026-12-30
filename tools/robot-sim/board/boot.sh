#!/bin/bash
# Turns this container into one of the robot's computers at start. BOARD says which one.
set -eu
SIM=/opt/robot-sim
mkdir -p /run/robot-sim
case "$BOARD" in
aos)
  systemctl start robot-sim-aos.service
  # The hotspot gateway: Field on 10.21.41.1 is really Field on NOS
  iptables -t nat -A PREROUTING -d 10.21.41.1 -p tcp --dport 8388 -j DNAT --to-destination 10.21.31.106
  iptables -t nat -A POSTROUTING -d 10.21.31.106 -p tcp --dport 8388 -j MASQUERADE
  ;;
nos)
  install -D -m 755 $SIM/drmap /opt/robot/share/slam/scripts/drmap_scripts/drmap
  ln -sf /opt/robot/share/slam/scripts/drmap_scripts/drmap /usr/local/bin/drmap
  install -D -m 755 $SIM/ros2 /opt/ros/foxy/bin/ros2
  install -D -m 644 $SIM/rclpy.py -t /opt/ros/foxy/lib/python3.8/site-packages
  echo 'export PATH=/opt/ros/foxy/bin:$PATH ROS_DISTRO=foxy PYTHONPATH=/opt/ros/foxy/lib/python3.8/site-packages' \
    > /opt/ros/foxy/setup.bash
  echo '<!-- pretend DDS settings -->' > /opt/robot/fastdds.xml
  mkdir -p /var/opt/robot/data/maps /var/opt/robot/data/localization_data /var/opt/robot/record
  # The vendor services seen on the real NOS. Here they only exist, so `systemctl status` finds them.
  for name in charge_manager cpunode global_planner handler hsLidar localization planner ptp_manage \
    reflective_column rsdriver rte_checker system_status traversability_estimation yesense; do
    printf '[Unit]\nDescription=%s (pretend, does nothing)\n[Service]\nExecStart=/bin/sleep infinity\n' $name \
      > /run/systemd/system/$name.service
  done
  systemctl daemon-reload
  systemctl start charge_manager cpunode global_planner handler hsLidar localization planner ptp_manage \
    reflective_column rsdriver rte_checker system_status traversability_estimation yesense
  ;;
gos)
  ip -o -4 addr | awk '/192\.168\.77\./ {print $2}' > /run/robot-sim/office-interface
  install -m 755 $SIM/btmgmt $SIM/nmcli /usr/bin/
  install -m 755 $SIM/lsusb /usr/local/bin/
  echo "import sys; sys.path.append('$SIM'); import sim_bluetooth; sim_bluetooth.install()" \
    > /usr/lib/python3/dist-packages/sim_bluetooth.pth
  # The adapter as /sys shows it: the driver on the robot gives the one stick two Wi-Fi interfaces. /sys itself cannot
  # be written, so a copy with these extra entries goes on top.
  if ! [ -e /sys/class/bluetooth/hci0/device ]; then
    usb=/run/robot-sim/usb/7-1 class=/run/robot-sim/class
    mkdir -p $usb/7-1:1.0 $class/bluetooth/hci0 $class/net/wlan0 $class/net/wlan1
    echo 0bda > $usb/idVendor; echo c820 > $usb/idProduct
    cp -a /sys/class/net/. $class/net/
    ln -s $usb/7-1:1.0 $class/bluetooth/hci0/device
    for name in wlan0 wlan1; do ln -s $usb/7-1:1.0 $class/net/$name/device; done
    for entry in /sys/class/*; do
      name=${entry##*/}
      [ $name = net ] || [ $name = bluetooth ] || ln -s ../devices/virtual/$name $class/$name
    done
    mount --bind $class /sys/class
  fi
  systemctl start robot-sim-x5.service robot360-field-office.socket
  ;;
esac
touch /run/robot-sim/ready
