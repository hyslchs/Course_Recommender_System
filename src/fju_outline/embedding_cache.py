"""Local build cache. Only identical document inputs share an embedding."""
from __future__ import annotations

import hashlib
import sqlite3
from pathlib import Path

import numpy as np
import orjson

from .artifacts import (
    EMBEDDING_GEMMA_DOCUMENT_PROMPT, EMBEDDING_GEMMA_MODEL, EMBEDDING_GEMMA_QUERY_PROMPT,
    EMBEDDING_GEMMA_REVISION, EmbeddingGemmaEncoder,
)


class CachedEncoder:
    model_name = EMBEDDING_GEMMA_MODEL
    model_revision = EMBEDDING_GEMMA_REVISION

    def __init__(self, path: Path, device: str | None = None):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, timeout=60)
        self.db.execute("CREATE TABLE IF NOT EXISTS documents (key BLOB PRIMARY KEY, vector BLOB NOT NULL)")
        self.device = device
        self.encoder = None
        self.computed = self.reused = 0

    def close(self):
        self.db.close()

    def encode_passages(self, texts):
        return self.encode_documents(texts)

    def encode_documents(self, texts, *, titles=None):
        titles = titles or ["none"] * len(texts)
        keys = [hashlib.sha256(orjson.dumps([
            self.model_name, self.model_revision, 768,
            EMBEDDING_GEMMA_DOCUMENT_PROMPT.format(title=title or "none", text=text),
        ])).digest() for title, text in zip(titles, texts, strict=True)]
        vectors = {}
        missing = {}
        for i, key in enumerate(keys):
            if key in vectors or key in missing:
                continue
            row = self.db.execute("SELECT vector FROM documents WHERE key=?", (key,)).fetchone()
            if row:
                v = np.frombuffer(row[0], dtype="<f4")
                if v.shape == (768,) and abs(np.linalg.norm(v) - 1) < 1e-4:
                    vectors[key] = v
                    continue
            missing[key] = i
        if missing:
            if self.encoder is None:
                self.encoder = EmbeddingGemmaEncoder(
                    self.model_name, model_revision=self.model_revision,
                    tokenizer_revision=self.model_revision, dimension=768,
                    document_prompt_template=EMBEDDING_GEMMA_DOCUMENT_PROMPT,
                    query_prompt_template=EMBEDDING_GEMMA_QUERY_PROMPT, device=self.device,
                )
            result = self.encoder.encode_documents(
                [texts[i] for i in missing.values()], titles=[titles[i] for i in missing.values()]
            )
            with self.db:
                for key, v in zip(missing, result, strict=True):
                    vectors[key] = v
                    self.db.execute("INSERT OR REPLACE INTO documents VALUES (?,?)",
                                    (key, v.astype("<f4").tobytes()))
            if (self.computed + len(missing)) // 5000 > self.computed // 5000:
                print(f"Encoded {self.computed + len(missing)} new texts", flush=True)
            self.computed += len(missing)
        self.reused += len(keys) - len(missing)
        return np.stack([vectors[key] for key in keys])
