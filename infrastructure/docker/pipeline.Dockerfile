
FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

COPY data_pipeline/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt \
    && useradd --create-home --uid 10001 pipeline

COPY --chown=pipeline:pipeline data_pipeline/ /app/data_pipeline/
COPY --chown=pipeline:pipeline infrastructure/seed-data/ /app/infrastructure/seed-data/

USER pipeline

CMD ["python", "-m", "data_pipeline.jobs.run_monthly_refresh"]
