# One image for all the computers. BOARD in compose.yaml decides which one a container plays.
# The real boards: Ubuntu 20.04.6, ARM64 (RK3588), Python 3.8, FFmpeg 4.2, Node 22.24.0 for Field.
FROM scratch AS node-amd64
ADD --checksum=sha256:d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2 https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.xz /node.tar.xz
FROM scratch AS node-arm64
ADD --checksum=sha256:2c80687029b236cb3db838be270e061391b6cee0bf32ac9aa303a3f15c405152 https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-arm64.tar.xz /node.tar.xz
ARG TARGETARCH
FROM node-${TARGETARCH} AS node

FROM ubuntu:20.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update -q && apt-get install -y -q --no-install-recommends \
    systemd systemd-sysv dbus libpam-systemd sudo openssh-server openssh-client iproute2 iptables procps curl \
    ca-certificates tzdata xz-utils python3 python3-cryptography python3-numpy ffmpeg git \
  && rm -rf /var/lib/apt/lists/*
COPY --from=node /node.tar.xz /tmp/
RUN mkdir /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 --no-same-owner \
  && rm /tmp/node.tar.xz && ln -s /opt/node/bin/node /usr/local/bin/node
# What the installer would download, so that a test needs no internet
ADD --chmod=644 --checksum=sha256:1e62a9f5e0c184826e6c906e341d8aca53793e4596eeaf4e0b191e7aca5c461c https://files.pythonhosted.org/packages/0a/ce/3adf9e742bb22e4a4b3435f24111cb46a1d12731ba655ee00bb5ab0308cc/bleak-0.22.3-py3-none-any.whl /opt/wheels/
ADD --chmod=644 --checksum=sha256:556c6d5378aa990d935eba24160b1af09e79f3382ba5aea484cac348d318d62c https://files.pythonhosted.org/packages/4c/31/81b84bf4e2ee6611112fe260b0806d9d30bfe1aeddbe296af2e7235e371d/dbus_fast-2.24.4-cp38-cp38-manylinux_2_17_aarch64.manylinux2014_aarch64.whl /opt/wheels/
ADD --chmod=644 --checksum=sha256:7405140ff1230c310e51dc27b3145b9092d659ce68ff733fb0cefe3ee42be028 https://files.pythonhosted.org/packages/a7/fa/e01228c2938de91d47b307831c62ab9e4001e747789d0b05baf779a6488c/async_timeout-4.0.3-py3-none-any.whl /opt/wheels/
ADD --chmod=644 --checksum=sha256:a439e7c04b49fec3e5d3e2beaa21755cadbbdc391694e28ccdd36ca4a1408f8c https://files.pythonhosted.org/packages/8b/54/b1ae86c0973cc6f0210b53d508ca3641fb6d0c56823f288d108bc7ab3cc8/typing_extensions-4.13.2-py3-none-any.whl /opt/wheels/
# The robot's account. Its password here is "robot" and works nowhere else. The laptop's account is "laptop".
# All boards share one host key, as on the real robot. It is made during the build and stays on this PC.
RUN chmod 755 /opt/wheels && ln -sf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime \
  && groupadd -f bluetooth && useradd -m -u 1003 -s /bin/bash -G sudo user && echo user:robot | chpasswd \
  && useradd -m -s /bin/bash laptop \
  && rm -f /etc/ssh/ssh_host_* && ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/ssh_host_ed25519_key \
  && printf 'PasswordAuthentication yes\nUseDNS no\n' > /etc/ssh/sshd_config.d/robot-sim.conf \
  && systemctl mask -- systemd-udevd.service systemd-resolved.service systemd-logind.service apt-daily.timer \
    apt-daily-upgrade.timer motd-news.timer e2scrub_all.timer fstrim.timer getty.target systemd-networkd.service \
    systemd-networkd-wait-online.service
# Test pictures for the two robot cameras, in H.265 like the real ones: the same size and rate, and every
# second picture complete by itself.
RUN mkdir -p /opt/robot-sim/video && cd /opt/robot-sim/video \
  && for v in front:testsrc2 rear:testsrc; do ffmpeg -nostdin -loglevel error -f lavfi \
    -i "${v#*:}=size=800x600:rate=30:duration=10" -pix_fmt yuv420p -c:v libx265 -preset fast -b:v 1500k \
    -x265-params keyint=2:min-keyint=2:open-gop=0:bframes=0:repeat-headers=1:log-level=error -f hevc "${v%:*}.h265"; done
COPY --chmod=755 board /opt/robot-sim
COPY --chmod=755 desk /opt/robot-sim/desk
RUN install -m 644 /opt/robot-sim/units/* /etc/systemd/system/ && systemctl enable robot-sim-board.service ssh.service
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
