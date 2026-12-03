"""Application creation and router registration.

AI-assisted changes (written with Codex), cited per the CSC398 AI policy.
"""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.health import router as health_router
from app.api.openapi import API_DESCRIPTION, OPENAPI_TAGS
from app.api.router import router as api_router
from app.core.body_limit import BodySizeLimitMiddleware
from app.core.config import Settings, get_settings
from app.core.errors import request_validation_error_handler
from app.integrations.supabase import SupabaseStorageError, SupabaseUnavailableError
from app.modules.voices.audio import AudioDecoder

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(application: FastAPI) -> AsyncIterator[None]:
    """Keep the voice check connection pool separate from other integrations."""
    async with (
        httpx.AsyncClient() as client,
        httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=None) as voice_check_client,
    ):
        application.state.http_client = client
        application.state.voice_check_client = voice_check_client
        yield


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings if settings is not None else get_settings()
    application = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        description=API_DESCRIPTION,
        openapi_tags=OPENAPI_TAGS,
        lifespan=lifespan,
    )
    application.state.settings = settings
    application.state.audio_decoder = AudioDecoder()
    application.add_exception_handler(
        RequestValidationError, request_validation_error_handler
    )

    @application.exception_handler(SupabaseUnavailableError)
    @application.exception_handler(SupabaseStorageError)
    async def supabase_unavailable(request: Request, exc: Exception) -> JSONResponse:
        # Authentication catches its own outages first, so this is the database
        # or Storage. A Storage error (not 429 or 5xx) means missing setup, such
        # as a bucket that was never created, so it is logged.
        if isinstance(exc, SupabaseStorageError):
            logger.error("Supabase Storage refused a request: %s", exc)
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"detail": "A backend service is unavailable. Try again later."},
        )

    # Room for the largest voice sample plus the multipart form around it.
    application.add_middleware(
        BodySizeLimitMiddleware, max_bytes=settings.voice_sample_max_bytes + 64 * 1024
    )
    # The frontend calls the API from another origin with a bearer token (not cookies), so
    # credentials stay off. Added last so it is outermost of our middleware and its headers are on
    # every handled response, including the body limit's 413. Not on an unhandled exception's 500:
    # Starlette's ServerErrorMiddleware sits outside it, so the browser reports a CORS error.
    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_allow_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    application.include_router(health_router)
    application.include_router(api_router)
    return application


app = create_app()
