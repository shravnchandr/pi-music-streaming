"""Lofi Station mood controller. Phase 3 ships this as a stub; Phase 4 fills it in."""
from fastapi import FastAPI

app = FastAPI(title="Lofi Station controller")


@app.get("/api/health")
def health() -> dict:
    return {"ok": True}
