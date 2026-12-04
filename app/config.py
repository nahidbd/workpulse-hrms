"""Centralized configuration for WorkPulse HRMS."""

import os
from dataclasses import dataclass
from datetime import time


def _parse_bool(value: str, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _parse_time(value: str, fallback: time) -> time:
    try:
        parts = value.strip().split(":")
        return time(int(parts[0]), int(parts[1]))
    except (ValueError, IndexError, AttributeError):
        return fallback


@dataclass(frozen=True)
class Settings:
    app_name: str
    database_url: str
    secret_key: str
    token_expire_minutes: int
    shift_start: time
    shift_end: time
    late_grace_minutes: int
    standard_daily_hours: float
    overtime_multiplier: float
    seed_demo_data: bool


def load_settings() -> Settings:
    return Settings(
        app_name=os.getenv("WORKPULSE_APP_NAME", "WorkPulse HRMS"),
        database_url=os.getenv("WORKPULSE_DATABASE_URL", "sqlite:///./workpulse.db"),
        secret_key=os.getenv(
            "WORKPULSE_SECRET_KEY",
            "workpulse-dev-secret-key-change-in-production-9f8e7d6c5b4a",
        ),
        token_expire_minutes=int(os.getenv("WORKPULSE_TOKEN_EXPIRE_MINUTES", "720")),
        shift_start=_parse_time(os.getenv("WORKPULSE_SHIFT_START", "09:00"), time(9, 0)),
        shift_end=_parse_time(os.getenv("WORKPULSE_SHIFT_END", "17:00"), time(17, 0)),
        late_grace_minutes=int(os.getenv("WORKPULSE_LATE_GRACE_MINUTES", "15")),
        standard_daily_hours=float(os.getenv("WORKPULSE_STANDARD_DAILY_HOURS", "8.0")),
        overtime_multiplier=float(os.getenv("WORKPULSE_OVERTIME_MULTIPLIER", "1.5")),
        seed_demo_data=_parse_bool(os.getenv("WORKPULSE_SEED_DEMO_DATA", "true"), True),
    )


settings = load_settings()
