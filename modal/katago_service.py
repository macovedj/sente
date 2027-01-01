"""
GoTogether Serverless KataGo GPU Analysis Service (Modal)
Runs KataGo b18c384nbt on an NVIDIA L4 GPU, stays warm briefly for interactive
"Ask Coach about Your Variation" follow-ups, and scales to $0 when idle.

Deploy:
  pip install modal
  modal setup
  modal secret create gotogether-katago KATAGO_API_TOKEN="<pick-a-long-random-token>"
  modal deploy modal/katago_service.py
"""

import json
import os
import subprocess
import threading
from typing import Any

import modal

APP_NAME = "gotogether-katago"
KATAGO_VERSION = "v1.19.0"
KATAGO_ZIP_URL = (
    f"https://github.com/lightvector/KataGo/releases/download/{KATAGO_VERSION}/"
    f"katago-{KATAGO_VERSION}-cuda12.1-cudnn8.9.7-linux-x64.zip"
)
MODEL_NAME = "kata1-b18c384nbt-s9996604416-d4316597426.bin.gz"
MODEL_URL = (
    "https://media.katagotraining.org/uploaded/networks/models/kata1/"
    f"{MODEL_NAME}"
)

ANALYSIS_CFG = """
logSearchInfo = false
logToStderr = true
reportAnalysisWinratesAs = BLACK
numAnalysisThreads = 2
numSearchThreadsPerAnalysisThread = 8
nnMaxBatchSize = 64
nnCacheSizePowerOfTwo = 21
nnMutexPoolSizePowerOfTwo = 16
maxVisits = 250
"""

image = (
    modal.Image.from_registry(
        "nvidia/cuda:12.1.1-cudnn8-runtime-ubuntu22.04", add_python="3.11"
    )
    .apt_install("curl", "unzip", "libzip4", "ca-certificates")
    .pip_install("fastapi[standard]>=0.115.0", "pydantic>=2.0.0")
    .run_commands(
        "mkdir -p /opt/katago",
        f"curl -fsSL '{KATAGO_ZIP_URL}' -o /tmp/katago.zip",
        "unzip -q /tmp/katago.zip -d /opt/katago",
        "chmod +x /opt/katago/katago",
        "rm -f /tmp/katago.zip",
        # KataGo v1.19+ Linux releases are AppImages; extract once at build time so no FUSE is needed in containers
        "cd /opt/katago && ./katago --appimage-extract && rm -f /opt/katago/katago && ln -s /opt/katago/squashfs-root/AppRun /opt/katago/katago",
        "/opt/katago/katago version",
        f"curl -fsSL '{MODEL_URL}' -o /opt/katago/{MODEL_NAME}",
    )
)

app = modal.App(APP_NAME, image=image)


class _KataGoProcess:
    """Thread-safe wrapper around a persistent `katago analysis` subprocess."""

    def __init__(self, cfg_path: str, model_path: str):
        self._lock = threading.Lock()
        self._seq = 0
        print("[katago] Spawning katago analysis process...", flush=True)
        self._proc = subprocess.Popen(
            ["/opt/katago/katago", "analysis", "-config", cfg_path, "-model", model_path],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=None,  # Stream directly to Modal container logs (never deadlock pipe)
            text=True,
            bufsize=1,
        )

    def query(self, payload: dict[str, Any], expected: int = 1) -> list[dict[str, Any]]:
        with self._lock:
            self._seq += 1
            qid = f"m_{self._seq}"
            req = {"id": qid, **payload}
            assert self._proc.stdin is not None and self._proc.stdout is not None
            self._proc.stdin.write(json.dumps(req) + "\n")
            self._proc.stdin.flush()

            results: list[dict[str, Any]] = []
            while len(results) < expected:
                line = self._proc.stdout.readline()
                if not line:
                    code = self._proc.poll()
                    raise RuntimeError(f"KataGo process exited unexpectedly (code={code})")
                line = line.strip()
                if not line:
                    continue
                if not line.startswith("{"):
                    print(f"[katago stdout] {line}", flush=True)
                    continue
                msg = json.loads(line)
                if msg.get("id") != qid:
                    continue
                if "error" in msg:
                    raise ValueError(msg["error"])
                results.append(msg)
            return results

    def is_alive(self) -> bool:
        return self._proc.poll() is None

    def close(self):
        try:
            if self._proc.stdin:
                self._proc.stdin.close()
            self._proc.terminate()
        except Exception:
            pass


def _trim_analysis(raw: dict[str, Any], include_ownership: bool = False) -> dict[str, Any]:
    root = raw.get("rootInfo") or {}
    infos = []
    for mi in (raw.get("moveInfos") or [])[:4]:
        infos.append({
            "move": mi.get("move", ""),
            "scoreLead": round(float(mi.get("scoreLead", 0.0)), 3),
            "winrate": round(float(mi.get("winrate", 0.5)), 4),
            "visits": int(mi.get("visits", 0)),
            "pv": list(mi.get("pv") or [])[:10],
        })
    out: dict[str, Any] = {
        "turnNumber": int(raw.get("turnNumber", 0)),
        "rootInfo": {
            "scoreLead": round(float(root.get("scoreLead", 0.0)), 3),
            "winrate": round(float(root.get("winrate", 0.5)), 4),
            "visits": int(root.get("visits", 0)),
        },
        "moveInfos": infos,
    }
    if include_ownership and isinstance(raw.get("ownership"), list):
        out["ownership"] = [round(float(v), 3) for v in raw["ownership"]]
    return out


def _select_key_turns(
    sweep_by_turn: dict[int, dict[str, Any]],
    moves: list[list[str]],
    target_color: str | None,
    max_moments: int,
    min_loss: float,
    min_gap: int = 6,
) -> list[int]:
    candidates: list[tuple[float, int]] = []
    total = min(len(moves), 240)
    for m in range(1, total + 1):
        color = moves[m - 1][0].upper()
        if target_color in ("B", "W") and color != target_color:
            continue
        before = sweep_by_turn.get(m - 1)
        after = sweep_by_turn.get(m)
        if not before or not after:
            continue
        sign = -1.0 if color == "W" else 1.0
        loss = (before["rootInfo"]["scoreLead"] - after["rootInfo"]["scoreLead"]) * sign
        if loss >= min_loss:
            candidates.append((loss, m))

    candidates.sort(key=lambda pair: pair[0], reverse=True)
    picked: list[int] = []
    for _, move_num in candidates:
        if len(picked) >= max_moments:
            break
        if any(abs(move_num - prev) < min_gap for prev in picked):
            continue
        picked.append(move_num)
    picked.sort()
    return picked


@app.cls(
    gpu="T4",
    scaledown_window=120,
    timeout=180,
    secrets=[modal.Secret.from_name("gotogether-katago")],
)
class KataGoService:
    @modal.enter()
    def startup(self):
        cfg_path = "/tmp/analysis.cfg"
        with open(cfg_path, "w", encoding="utf-8") as f:
            f.write(ANALYSIS_CFG)
        self.engine = _KataGoProcess(cfg_path, f"/opt/katago/{MODEL_NAME}")
        print("[katago] Container started; FastAPI ready.", flush=True)

    @modal.exit()
    def shutdown(self):
        if hasattr(self, "engine"):
            self.engine.close()

    def _check_auth(self, auth_header: str | None):
        expected = os.environ.get("KATAGO_API_TOKEN", "")
        if expected and auth_header != f"Bearer {expected}":
            from fastapi import HTTPException
            raise HTTPException(status_code=401, detail="Unauthorized")

    @modal.asgi_app()
    def web(self):
        from fastapi import FastAPI, Header, HTTPException
        from pydantic import BaseModel, Field

        api = FastAPI(title="GoTogether KataGo Analysis Service")

        class AnalyzeRequest(BaseModel):
            rules: str = "japanese"
            komi: float = 6.5
            size: int = Field(default=19, ge=9, le=19)
            initialStones: list[list[str]] = Field(default_factory=list)
            moves: list[list[str]] = Field(default_factory=list)
            targetColor: str | None = None
            sweepVisits: int = Field(default=30, ge=5, le=100)
            deepVisits: int = Field(default=250, ge=50, le=800)
            maxMoments: int = Field(default=5, ge=1, le=8)
            minLoss: float = Field(default=2.5, ge=0.5, le=20.0)

        class WhatIfRequest(BaseModel):
            rules: str = "japanese"
            komi: float = 6.5
            size: int = Field(default=19, ge=9, le=19)
            initialStones: list[list[str]] = Field(default_factory=list)
            prefixMoves: list[list[str]] = Field(default_factory=list)
            variationMoves: list[list[str]] = Field(default_factory=list)
            visits: int = Field(default=220, ge=30, le=600)

        @api.get("/health")
        def health():
            return {
                "ok": True,
                "model": MODEL_NAME,
                "katagoAlive": self.engine.is_alive(),
            }

        @api.get("/selftest")
        def selftest():
            import time
            t0 = time.time()
            try:
                res = self.engine.query({
                    "rules": "japanese",
                    "komi": 6.5,
                    "boardXSize": 19,
                    "boardYSize": 19,
                    "moves": [],
                    "analyzeTurns": [0],
                    "maxVisits": 1,
                }, expected=1)[0]
                return {
                    "ok": True,
                    "elapsedSec": round(time.time() - t0, 2),
                    "scoreLead": res.get("rootInfo", {}).get("scoreLead"),
                    "model": MODEL_NAME,
                }
            except Exception as exc:
                raise HTTPException(status_code=500, detail=str(exc))

        @api.post("/analyze")
        def analyze(req: AnalyzeRequest, authorization: str | None = Header(default=None)):
            self._check_auth(authorization)
            if len(req.moves) < 4:
                raise HTTPException(status_code=400, detail="Game needs at least 4 moves to analyze.")
            rules = "chinese" if "chin" in req.rules.lower() else "japanese"
            max_turn = min(len(req.moves), 240)
            turns = list(range(0, max_turn + 1))

            # Pass 1: Fast full-game sweep
            sweep_raw = self.engine.query({
                "rules": rules,
                "komi": req.komi,
                "boardXSize": req.size,
                "boardYSize": req.size,
                "initialStones": req.initialStones,
                "moves": req.moves[:max_turn],
                "analyzeTurns": turns,
                "maxVisits": req.sweepVisits,
            }, expected=len(turns))

            sweep_trimmed = [_trim_analysis(r, include_ownership=False) for r in sweep_raw]
            sweep_by_turn = {r["turnNumber"]: r for r in sweep_trimmed}

            key_moves = _select_key_turns(
                sweep_by_turn, req.moves, req.targetColor, req.maxMoments, req.minLoss
            )

            # Pass 2: Deep targeted ownership analysis on key moments
            moments_raw = []
            for m in key_moves:
                prefix = req.moves[: m - 1]
                played_seq = req.moves[:m]
                before = self.engine.query({
                    "rules": rules,
                    "komi": req.komi,
                    "boardXSize": req.size,
                    "boardYSize": req.size,
                    "initialStones": req.initialStones,
                    "moves": prefix,
                    "analyzeTurns": [len(prefix)],
                    "maxVisits": req.deepVisits,
                    "includeOwnership": True,
                }, expected=1)[0]

                best_gtp = (before.get("moveInfos") or [{}])[0].get("move") or req.moves[m - 1][1]
                mover_color = req.moves[m - 1][0]

                played = self.engine.query({
                    "rules": rules,
                    "komi": req.komi,
                    "boardXSize": req.size,
                    "boardYSize": req.size,
                    "initialStones": req.initialStones,
                    "moves": played_seq,
                    "analyzeTurns": [len(played_seq)],
                    "maxVisits": req.deepVisits,
                    "includeOwnership": True,
                }, expected=1)[0]

                best_seq = [*prefix, [mover_color, best_gtp]]
                best = self.engine.query({
                    "rules": rules,
                    "komi": req.komi,
                    "boardXSize": req.size,
                    "boardYSize": req.size,
                    "initialStones": req.initialStones,
                    "moves": best_seq,
                    "analyzeTurns": [len(best_seq)],
                    "maxVisits": req.deepVisits,
                    "includeOwnership": True,
                }, expected=1)[0]

                moments_raw.append({
                    "moveNum": m,
                    "beforeAnalysis": _trim_analysis(before, include_ownership=True),
                    "playedAnalysis": _trim_analysis(played, include_ownership=True),
                    "bestAnalysis": _trim_analysis(best, include_ownership=True),
                })

            return {
                "model": MODEL_NAME,
                "sweep": sweep_trimmed,
                "momentsRaw": moments_raw,
            }

        @api.post("/whatif")
        def whatif(req: WhatIfRequest, authorization: str | None = Header(default=None)):
            self._check_auth(authorization)
            if not req.variationMoves or len(req.variationMoves) > 20:
                raise HTTPException(status_code=400, detail="Provide 1 to 20 variation moves.")
            rules = "chinese" if "chin" in req.rules.lower() else "japanese"
            full_seq = [*req.prefixMoves, *req.variationMoves]

            base = self.engine.query({
                "rules": rules,
                "komi": req.komi,
                "boardXSize": req.size,
                "boardYSize": req.size,
                "initialStones": req.initialStones,
                "moves": req.prefixMoves,
                "analyzeTurns": [len(req.prefixMoves)],
                "maxVisits": req.visits,
                "includeOwnership": True,
            }, expected=1)[0]

            after = self.engine.query({
                "rules": rules,
                "komi": req.komi,
                "boardXSize": req.size,
                "boardYSize": req.size,
                "initialStones": req.initialStones,
                "moves": full_seq,
                "analyzeTurns": [len(full_seq)],
                "maxVisits": req.visits,
                "includeOwnership": True,
            }, expected=1)[0]

            return {
                "model": MODEL_NAME,
                "baseAnalysis": _trim_analysis(base, include_ownership=True),
                "varAnalysis": _trim_analysis(after, include_ownership=True),
            }

        return api

    @modal.method()
    def smoke_test(self) -> dict[str, Any]:
        import time
        t0 = time.time()
        res = self.engine.query({
            "rules": "japanese",
            "komi": 6.5,
            "boardXSize": 19,
            "boardYSize": 19,
            "moves": [],
            "analyzeTurns": [0],
            "maxVisits": 1,
        }, expected=1)[0]
        return {
            "ok": True,
            "elapsedSec": round(time.time() - t0, 2),
            "scoreLead": res.get("rootInfo", {}).get("scoreLead"),
            "model": MODEL_NAME,
        }


@app.local_entrypoint()
def main():
    print(KataGoService().smoke_test.remote())
