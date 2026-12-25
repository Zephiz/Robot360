# One recipe for both computers. PC: docker compose up. Robot: compose.robot.yml adds the AI chip.
ARG BASE=python:3.11-slim-bookworm
FROM ${BASE}
ARG CHIP=0
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libgomp1 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir numpy==1.26.4 opencv-python-headless==4.10.0.84 onnxruntime==1.19.2 && if [ "$CHIP" = 1 ]; then pip install --no-cache-dir rknn-toolkit-lite2==2.3.2; fi
RUN useradd -u 10001 watch && mkdir -p /data /app/models && chown watch /data
WORKDIR /app
COPY . /app
USER watch
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=4s --start-period=30s CMD python -c "import json,urllib.request as u,sys;sys.exit(0 if json.load(u.urlopen('http://127.0.0.1:8080/health',timeout=3))['camera'] else 1)"
CMD ["python", "main.py", "config.json"]
