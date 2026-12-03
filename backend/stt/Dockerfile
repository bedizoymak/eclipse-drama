FROM python:3.11-slim
RUN pip install --no-cache-dir faster-whisper
# Models are fetched on first use into the /models volume (so any Whisper size can be evaluated without a rebuild).
ENV HF_HOME=/models/hf WHISPER_MODEL=small
WORKDIR /app
COPY app.py .
EXPOSE 8000
CMD ["python", "app.py"]
