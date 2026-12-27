FROM python:3.11-slim
WORKDIR /app
COPY auth.py .
ENV PYTHONDONTWRITEBYTECODE=1
USER 1000:1000
CMD ["python", "auth.py", "serve"]
