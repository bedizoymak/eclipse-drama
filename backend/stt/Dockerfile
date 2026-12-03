FROM python:3.11-slim
RUN pip install --no-cache-dir faster-whisper argostranslate
ENV HF_HOME=/models/hf ARGOS_PACKAGES_DIR=/models/argos WHISPER_MODEL=small
WORKDIR /app
COPY preload.py .
# Bake models into the image so runtime needs no downloads.
RUN python preload.py
COPY app.py .
EXPOSE 8000
CMD ["python", "app.py"]
