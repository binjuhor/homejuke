FROM alpine:3
RUN apk add --no-cache python3 yt-dlp
COPY main.py /app/main.py
# yt-dlp and the program it runs YouTube's code with keep files here.
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
USER 1000:1000
EXPOSE 5000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s CMD wget -qO /dev/null http://127.0.0.1:5000/health
CMD ["python3", "/app/main.py"]
