# Images for the backend API and the mock voice pipeline.
#
# Development stages (`api`, `pipeline`): built by the repository's compose.yaml, with dev
# dependencies and reloading servers. See the root README ("Local development").
# Production stages (`api-prod`, `pipeline-mock-prod`): built by deploy/deploy-cloud-run.sh for
# Google Cloud Run, without dev dependencies, running as a non-root user. See deploy/README.md.
#
# AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.

FROM python:3.14-slim AS base

# ffmpeg decodes uploaded voice samples.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.13.1 /uv /uvx /bin/

ENV UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    PYTHONUNBUFFERED=1 \
    PATH="/app/.venv/bin:$PATH"

WORKDIR /app


# ---- Development ----

FROM base AS dev-deps

# Dependencies first, so editing source does not reinstall them.
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen


FROM dev-deps AS api

COPY . .

EXPOSE 8000
CMD ["fastapi", "dev", "--host", "0.0.0.0", "--port", "8000"]


# The mock voice pipeline only needs FastAPI, so it runs from the backend's environment.
# `voice-pipeline` is an extra build context (compose.yaml points it at voice-pipeline/).
FROM dev-deps AS pipeline

COPY --from=voice-pipeline . /pipeline

EXPOSE 8001
CMD ["uvicorn", "--app-dir", "/pipeline", "mock_server:app", "--host", "0.0.0.0", "--port", "8001", "--reload", "--reload-dir", "/pipeline"]


# ---- Production ----

FROM base AS prod-deps

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev \
    && useradd --system --no-create-home app


FROM prod-deps AS api-prod

COPY . .

USER app
EXPOSE 8000
# One worker per instance: Cloud Run adds instances as needed. --proxy-headers with
# --forwarded-allow-ips trusts the X-Forwarded-* headers from Cloud Run's front end, which is the
# only way in.
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--forwarded-allow-ips", "*"]


# The mock voice pipeline, for a deployment without a GPU: a tone for a voice and canned results.
FROM prod-deps AS pipeline-mock-prod

COPY --from=voice-pipeline . /pipeline

USER app
EXPOSE 8001
CMD ["uvicorn", "--app-dir", "/pipeline", "mock_server:app", "--host", "0.0.0.0", "--port", "8001", "--proxy-headers", "--forwarded-allow-ips", "*"]
