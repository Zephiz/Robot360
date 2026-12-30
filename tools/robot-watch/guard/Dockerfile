# Holds the network that the watch program runs in. The rules are set before watch starts, and watch itself may not change them.
ARG BASE=alpine:3.21
FROM ${BASE}
RUN apk add --no-cache iptables iptables-legacy
COPY guard.sh /guard.sh
HEALTHCHECK --interval=5s --timeout=2s --start-period=5s CMD test -f /tmp/ready
CMD ["sh", "/guard.sh"]
