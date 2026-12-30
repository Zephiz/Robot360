# One recipe for both computers. PC: docker compose up. Robot: compose.robot.yml adds the AI chip.
ARG BASE=python:3.11-slim-bookworm
FROM ${BASE}
ARG CHIP=0
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg libgomp1 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir numpy==1.26.4 opencv-python-headless==4.10.0.84 onnxruntime==1.19.2 && if [ "$CHIP" = 1 ]; then pip install --no-cache-dir rknn-toolkit-lite2==2.3.2; fi
RUN useradd -u 10001 watch && mkdir -p /app/models
WORKDIR /app
COPY . /app
USER watch
# NumPy would start helper threads on every processor core before the program can choose its own
ENV OPENBLAS_NUM_THREADS=1
EXPOSE 8091
HEALTHCHECK --interval=15s --timeout=4s --start-period=120s CMD python -c "import urllib.request as u;u.urlopen('http://127.0.0.1:8091/health',timeout=3)"
CMD ["python", "main.py", "config.json"]
