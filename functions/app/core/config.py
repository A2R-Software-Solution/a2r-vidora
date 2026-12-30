"""Environment settings: definitions and validation; values come from .env."""
from functools import lru_cache
from pathlib import Path
from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from app.core.vad_config import VadSettings


class Settings(BaseSettings):
    vad: VadSettings = Field(default_factory=VadSettings)
    model_config = SettingsConfigDict(
        env_file=Path(__file__).resolve().parents[2] / ".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    environment: str
    ai_enabled: bool
    app_name: str
    video_retention_hours: int = Field(gt=0)
    pool_pre_ping: bool
    pool_size: int
    max_overflow: int
    pool_recycle: int

    database_url: str | None = None
    groq_api_key: str | None = None
    groq_api_key_fallback: str | None = None
    recaptcha_secret_key: str | None = None
    recaptcha_min_score: float
    recaptcha_allowed_hostnames_csv: str
    google_credentials_path: str | None = None
    
    gcp_project_id: str | None = None
    youtube_cookie_secret_ids: list[str]
    # Secret Manager secret holding the per-account proxies (see docs/YOUTUBE_PROXY.md);
    # empty means YouTube is reached directly, as before.
    youtube_proxy_secret_id: str | None = None
    # Admin-editable switches (0/1), see services/runtime_settings.py.
    youtube_proxy_enabled: int = Field(default=0, ge=0, le=1)
    youtube_proxy_direct_fallback: int = Field(default=0, ge=0, le=1)
    # Base URL of the bgutil PO-token service (Cloud Run); empty disables it.
    pot_provider_url: str | None = None

    # Required operational settings: values are supplied by environment files.
    cors_origins_csv: str
    chat_model: str
    stt_model: str
    stt_concurrency: int = Field(default=3, ge=1, le=5)
    # Groq's free plan for whisper-large-v3 (checked 2026-12-27).
    stt_requests_per_minute: int = Field(default=10, gt=0)
    stt_requests_per_day: int = Field(default=100, gt=0)
    stt_audio_seconds_per_hour: int = Field(default=1800, gt=0)
    stt_audio_seconds_per_day: int = Field(default=7200, gt=0)
    answer_max_tokens: int = Field(gt=0)
    answer_temperature: float
    provider_timeout_seconds: float
    summary_max_tokens: int = Field(gt=0)
    summary_max_input_chars: int = Field(gt=0)
    submit_limit: int = Field(gt=0)
    submit_window_seconds: int = Field(gt=0)
    question_limit: int = Field(gt=0)
    question_window_seconds: int = Field(gt=0)
    # Enable only behind a trusted proxy; count forwarded entries from the right.
    rate_limit_trusted_proxy_hops: int = Field(default=0, ge=0)
    recaptcha_verify_url: str
    recaptcha_timeout_seconds: float
    cookie_cache_ttl_seconds: int = Field(gt=0)
    # Enabled Secret Manager versions kept per cookie secret; older ones are destroyed.
    cookie_versions_kept: int = Field(default=5, ge=2)
    max_video_duration_seconds: int = Field(gt=0)
    anonymous_max_video_duration_seconds: int = Field(default=2100, gt=0)
    download_timeout_seconds: float
    download_retries: int = Field(ge=0)
    audio_quality: str
    analysis_timeout_seconds: float
    stale_processing_seconds: int = Field(gt=0)
    target_chunk_chars: int = Field(gt=0)
    max_chunk_chars: int = Field(gt=0)
    max_question_chars: int = Field(gt=0)
    embedding_model: str
    embedding_batch_size: int = Field(gt=0)
    vidora_function_max_instances: int = Field(gt=0)
    vidora_function_memory_mb: int = Field(gt=0)
    vidora_function_cpu: int = Field(gt=0)
    vidora_function_timeout_seconds: int = Field(gt=0)
    task_function_timeout_seconds: int = Field(default=900, gt=0, le=1800)
    vidora_function_concurrency: int = Field(gt=0)
    task_max_attempts: int = Field(gt=0)
    task_max_concurrent_dispatches: int = Field(gt=0)
    video_processing_task: str
    shorts_enabled: bool = False
    shorts_bucket: str | None = None
    shorts_signer_email: str | None = None
    shorts_processing_task: str = "processshort"
    shorts_timeout_seconds: int = Field(default=600, ge=60, le=800)
    shorts_retention_hours: int = Field(default=24, gt=0)
    # Song Merger: joins trimmed sections of YouTube videos / uploaded audio.
    audio_merge_enabled: bool = False
    audio_merge_bucket: str | None = None
    audio_merge_signer_email: str | None = None
    audio_merge_processing_task: str = "processaudiomerge"
    audio_merge_timeout_seconds: int = Field(default=600, ge=60, le=800)
    audio_merge_retention_hours: int = Field(default=24, gt=0)
    audio_merge_max_tracks: int = Field(default=10, ge=2, le=20)
    audio_merge_max_segment_seconds: int = Field(default=600, gt=0)
    audio_merge_max_total_seconds: int = Field(default=1800, gt=0)
    audio_merge_max_upload_bytes: int = Field(default=10 * 1024 * 1024, gt=0)
    # Whole request, so many uploads cannot exceed the platform's body limit.
    audio_merge_max_request_bytes: int = Field(default=25 * 1024 * 1024, gt=0)
    # Cost = started minutes of selected audio + this per track after the first.
    audio_merge_extra_track_credits: int = Field(default=1, ge=0)
    # Song Merger Pro editor: a YouTube track is fetched once for its waveform
    # and preview, then reused by the merge. Loading costs no credits, so it is
    # bounded by length, by a per-owner hourly count and by a short lifetime.
    audio_merge_source_max_seconds: int = Field(default=900, gt=0)
    audio_merge_source_retention_minutes: int = Field(default=180, ge=30)
    audio_merge_sources_per_hour: int = Field(default=20, gt=0)
    audio_merge_source_task: str = "prepareaudiosource"
    audio_merge_source_timeout_seconds: int = Field(default=300, ge=60, le=800)
    # Local development only: prepare sources inside the API process instead of Cloud Tasks.
    audio_merge_sources_inline: bool = False
    # Media Downloader: audio/video files from YouTube links, priced by quality.
    # Paid from the same credits as analysis.
    media_download_enabled: bool = False
    media_download_bucket: str | None = None
    media_download_signer_email: str | None = None
    media_download_processing_task: str = "processmediadownload"
    media_download_timeout_seconds: int = Field(default=900, ge=60, le=1500)
    media_download_retention_hours: int = Field(default=24, gt=0)
    media_download_max_seconds: int = Field(default=1800, gt=0)
    # Uploaded video/audio files as an analysis source (signed-in users only).
    # The browser uploads straight to this bucket; the file is deleted once
    # the analysis completes, except a video uploaded on the Reels page, which
    # is kept for upload_reels_file_hours so reels can be cut from it.
    uploads_enabled: bool = False
    upload_bucket: str | None = None
    upload_signer_email: str | None = None
    upload_max_video_bytes: int = Field(default=2 * 1024 ** 3, gt=0)
    upload_max_audio_bytes: int = Field(default=300 * 1024 ** 2, gt=0)
    # How long an upload may take before it must be submitted.
    upload_session_hours: int = Field(default=24, gt=0)
    upload_extract_timeout_seconds: int = Field(default=600, ge=60)
    # Same for paid and free users; the bucket's lifecycle rule must be longer.
    upload_reels_file_hours: int = Field(default=24, gt=0)
    # PDF chat: the browser reads the PDF and sends its text; the file never comes here.
    pdf_chat_enabled: bool = False
    document_processing_task: str = "processdocument"
    document_timeout_seconds: int = Field(default=600, ge=60, le=1500)
    # Own setting: a retry continues with the unfinished part and costs nothing extra.
    document_max_attempts: int = Field(default=3, gt=0)
    document_max_pages: int = Field(default=200, gt=0)
    document_max_chars: int = Field(default=600_000, gt=0)
    # Cost = pages with text or characters, whichever comes out higher, so that
    # very dense pages (or text sent as one "page") are not cheaper.
    document_pages_per_credit: int = Field(default=5, gt=0)
    document_chars_per_page: int = Field(default=2500, gt=0)
    # Documents one user may have in preparation at the same time.
    document_max_active: int = Field(default=3, gt=0)
    # Let Vidu Edit, the AI in the PDF editor. While off, admins can already use it.
    pdf_agent_enabled: bool = False
    pdf_agent_credit_cost: int = Field(default=1, gt=0)
    cleanup_schedule: str
    qa_page_size: int = Field(gt=0)
    qa_max_page_size: int = Field(gt=0)
    retrieval_short_seconds: int = Field(gt=0)
    retrieval_medium_seconds: int = Field(gt=0)
    retrieval_short_k: int = Field(gt=0)
    retrieval_medium_k: int = Field(gt=0)
    retrieval_long_k: int = Field(gt=0)
    retrieval_candidate_multiplier: int = Field(gt=0)
    retrieval_min_candidates: int = Field(gt=0)
    retrieval_rrf_k: int = Field(gt=0)
    # Credits: 1 credit = 1 started minute of analysed video. Only signed-in
    # users get free credits, once: a signup bonus that never renews (the name
    # user_monthly_credits is kept so stored settings and .env keep working).
    # Question limits reset at midnight IST.
    user_monthly_credits: int = Field(default=80, ge=0)
    short_credit_cost: int = Field(default=5, gt=0)
    user_daily_questions: int = Field(default=50, ge=0)
    # "Unlimited" chat for accounts holding purchased credits, with an abuse cap.
    paid_daily_questions: int = Field(default=500, ge=0)
    # Perks for accounts holding purchased credits when they submit a video.
    paid_retention_hours: int = Field(default=168, gt=0)
    video_priority_processing_task: str = "processvideopriority"
    task_priority_max_concurrent_dispatches: int = Field(default=2, gt=0)
    # Share of every STT quota window that free videos may use; the rest is
    # kept for paid videos. 1.0 disables the reservation.
    stt_free_share: float = Field(default=0.8, gt=0, le=1)
    # Credit pack payments through Razorpay. Secrets come from Secret Manager.
    payments_enabled: bool = False
    razorpay_key_id: str | None = None
    razorpay_key_secret: str | None = None
    razorpay_webhook_secret: str | None = None
    razorpay_api_url: str = "https://api.razorpay.com/v1"
    razorpay_timeout_seconds: float = Field(default=10, gt=0)
    # Credit packs (one-time, USD). Editable from the admin panel.
    pack_topup_credits: int = Field(default=120, gt=0)
    pack_topup_amount_cents: int = Field(default=259, gt=0)
    pack_starter_credits: int = Field(default=300, gt=0)
    pack_starter_amount_cents: int = Field(default=500, gt=0)
    pack_pro_credits: int = Field(default=800, gt=0)
    pack_pro_amount_cents: int = Field(default=1000, gt=0)
    # Off while the Razorpay account is US-based: it can only take USD, and INR
    # payments fail at checkout with "Currency is invalid". Needs an Indian account.
    inr_payments_enabled: bool = False
    # The same packs for buyers in India, in paise (INR). Editable from the admin panel.
    pack_topup_amount_paise: int = Field(default=10000, gt=0)
    pack_starter_amount_paise: int = Field(default=20000, gt=0)
    pack_pro_amount_paise: int = Field(default=50000, gt=0)
    # Only for admin revenue totals, which are shown in US dollars.
    admin_inr_per_usd: float = Field(default=88, gt=0)

    @property
    def cors_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins_csv.split(",") if origin.strip()]

    @model_validator(mode="after")
    def validate_budgets(self):
        if self.qa_page_size > self.qa_max_page_size:
            raise ValueError("QA_PAGE_SIZE must not exceed QA_MAX_PAGE_SIZE")
        if self.retrieval_short_seconds > self.retrieval_medium_seconds:
            raise ValueError("Retrieval duration thresholds must be ordered")
        if self.target_chunk_chars > self.max_chunk_chars:
            raise ValueError("TARGET_CHUNK_CHARS must not exceed MAX_CHUNK_CHARS")
        if self.analysis_timeout_seconds >= self.vidora_function_timeout_seconds:
            raise ValueError("ANALYSIS_TIMEOUT_SECONDS must be below VIDORA_FUNCTION_TIMEOUT_SECONDS")
        if self.stale_processing_seconds <= self.task_function_timeout_seconds:
            raise ValueError("STALE_PROCESSING_SECONDS must exceed TASK_FUNCTION_TIMEOUT_SECONDS")
        if self.anonymous_max_video_duration_seconds > self.max_video_duration_seconds:
            raise ValueError("ANONYMOUS_MAX_VIDEO_DURATION_SECONDS must not exceed MAX_VIDEO_DURATION_SECONDS")
        if self.stt_requests_per_day < self.stt_requests_per_minute:
            raise ValueError("STT_REQUESTS_PER_DAY must cover one minute of requests")
        if self.upload_extract_timeout_seconds >= self.task_function_timeout_seconds:
            raise ValueError("UPLOAD_EXTRACT_TIMEOUT_SECONDS must be below TASK_FUNCTION_TIMEOUT_SECONDS")
        if self.stale_processing_seconds <= self.document_timeout_seconds:
            raise ValueError("STALE_PROCESSING_SECONDS must exceed DOCUMENT_TIMEOUT_SECONDS")
        if self.stt_audio_seconds_per_day < self.stt_audio_seconds_per_hour:
            raise ValueError("STT_AUDIO_SECONDS_PER_DAY must cover one hour of audio")
        return self

    @property
    def is_production(self) -> bool:
        return self.environment.lower() == "production"

    @property
    def recaptcha_allowed_hostnames(self) -> set[str]:
        return {
            hostname.strip().lower()
            for hostname in self.recaptcha_allowed_hostnames_csv.split(",")
            if hostname.strip()
        }


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
