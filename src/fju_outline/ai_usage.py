"""Persistent quota and usage accounting for LLM search planning."""

from __future__ import annotations

import sqlite3
import threading
from datetime import datetime
from pathlib import Path


class UsageLimitError(Exception):
    """The monthly quota was reached before sending a request."""


class UsageLedger:
    """Persistent monthly call guard that intentionally never stores request text."""

    def __init__(self, path: Path, monthly_limit: int) -> None:
        self.path = path
        self.monthly_limit = monthly_limit
        self._lock = threading.Lock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with sqlite3.connect(self.path) as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS ai_usage (
                    month TEXT PRIMARY KEY,
                    calls INTEGER NOT NULL DEFAULT 0,
                    input_tokens INTEGER NOT NULL DEFAULT 0,
                    output_tokens INTEGER NOT NULL DEFAULT 0,
                    completed INTEGER NOT NULL DEFAULT 0,
                    failed INTEGER NOT NULL DEFAULT 0,
                    model TEXT NOT NULL
                )
                """
            )

    @staticmethod
    def current_month() -> str:
        return datetime.now().astimezone().strftime("%Y-%m")

    def reserve_call(self, model: str) -> None:
        month = self.current_month()
        with self._lock, sqlite3.connect(self.path, timeout=5) as connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT calls FROM ai_usage WHERE month = ?", (month,)).fetchone()
            calls = int(row[0]) if row else 0
            if calls >= self.monthly_limit:
                raise UsageLimitError("本月 AI 搜尋判讀額度已用完，請下個月再試。")
            connection.execute(
                """
                INSERT INTO ai_usage(month, calls, model) VALUES (?, 1, ?)
                ON CONFLICT(month) DO UPDATE SET calls = calls + 1, model = excluded.model
                """,
                (month, model),
            )
            connection.commit()

    def record_result(self, *, input_tokens: int, output_tokens: int, success: bool) -> None:
        month = self.current_month()
        column = "completed" if success else "failed"
        with self._lock, sqlite3.connect(self.path, timeout=5) as connection:
            connection.execute(
                f"UPDATE ai_usage SET input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, {column} = {column} + 1 WHERE month = ?",
                (max(0, input_tokens), max(0, output_tokens), month),
            )
            connection.commit()
