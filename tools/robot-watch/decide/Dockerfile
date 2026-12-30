# The decision model's server. bin/ holds llama-server for this kind of computer (amd64 or arm64), built from llama.cpp v1.2.0.
ARG BASE=ubuntu:24.04
FROM ${BASE}
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 libstdc++6 && rm -rf /var/lib/apt/lists/* && useradd -u 10001 decide
COPY bin/llama-server-${TARGETARCH} /usr/local/bin/llama-server
COPY serve.sh /serve.sh
USER decide
EXPOSE 9931
ENTRYPOINT ["sh", "/serve.sh"]
