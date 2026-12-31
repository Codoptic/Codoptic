#!/usr/bin/env python3
"""Speech to text on this Mac, kept in memory between requests.

Codoptic starts this file with the Python environment under its state folder and talks to it in JSON lines:
one request per line on stdin, one reply per line on stdout. The model loads once, at start. Recordings are
converted to 16 kHz mono with ffmpeg, read here, and never written anywhere else. The process stops by itself
after --idle-seconds with no request, and Codoptic starts it again on the next recording.

Modes (run by Codoptic's setup, not by the chat):
  --check              import the speech runtime and print what it is
  --prefetch REPO      download a model from Hugging Face into the usual cache
Serve mode (default) needs --backend, --model and --ffmpeg.
"""
from __future__ import annotations

import argparse
import json
import queue
import subprocess
import sys
import threading
from typing import Any

SAMPLE_RATE = 16000
MLX = "mlx"
FASTER = "faster-whisper"

# Replies go to the real stdout. Libraries print progress there, so everything else is sent to stderr.
PROTOCOL_OUT = sys.stdout
sys.stdout = sys.stderr


def emit(message: dict[str, Any]) -> None:
    PROTOCOL_OUT.write(json.dumps(message, ensure_ascii=False) + "\n")
    PROTOCOL_OUT.flush()


class WorkerError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def decode(path: str, ffmpeg: str):
    """The recording as float32 samples at 16 kHz mono, or a WorkerError when ffmpeg cannot read it."""
    import numpy as np

    try:
        completed = subprocess.run(
            [ffmpeg, "-loglevel", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", str(SAMPLE_RATE), "-"],
            capture_output=True,
            check=False,
            timeout=120,
        )
    except FileNotFoundError as error:
        raise WorkerError("no-ffmpeg", "FFmpeg is needed to read this recording. Install it with brew install ffmpeg.") from error
    if completed.returncode != 0 or not completed.stdout:
        raise WorkerError("bad-audio", "This recording could not be read. Try again.")
    return np.frombuffer(completed.stdout, dtype=np.float32)


def segment_record(segment: Any) -> dict[str, Any]:
    """One segment as the app reads it: its words and the model's own confidence in them. Works for a dict or an object."""
    def field(name: str) -> Any:
        value = segment.get(name) if isinstance(segment, dict) else getattr(segment, name, None)
        return float(value) if isinstance(value, (int, float)) else None

    text = segment.get("text", "") if isinstance(segment, dict) else getattr(segment, "text", "")
    return {
        "text": str(text),
        "no_speech_prob": field("no_speech_prob"),
        "avg_logprob": field("avg_logprob"),
        "compression_ratio": field("compression_ratio"),
    }


class Engine:
    """One loaded model. transcribe() returns the text, the language the model heard, and each segment's confidence."""

    def __init__(self, backend: str, model: str):
        self.backend = backend
        self.model = model
        if backend == MLX:
            import mlx_whisper  # noqa: F401  (a missing package is reported at load)
            # mlx-whisper keeps the last model it used in ModelHolder. Loading it now means the first recording
            # does not wait for the weights. If this version has no such holder, the first recording loads it.
            try:
                import mlx.core as mx
                from mlx_whisper.transcribe import ModelHolder

                ModelHolder.get_model(model, mx.float16)
            except (ImportError, AttributeError):
                pass
        elif backend == FASTER:
            from faster_whisper import WhisperModel

            self._model = WhisperModel(model, device="cpu", compute_type="int8")
        else:
            raise WorkerError("model", f"Unknown speech runtime: {backend}")

    def transcribe(self, audio, language: str | None) -> tuple[str, str | None, list[dict[str, Any]]]:
        if self.backend == MLX:
            import mlx_whisper

            result = mlx_whisper.transcribe(audio, path_or_hf_repo=self.model, language=language, verbose=None)
            segments = [segment_record(segment) for segment in result.get("segments") or []]
            return str(result.get("text", "")).strip(), result.get("language"), segments
        segments, info = self._model.transcribe(audio, language=language, beam_size=5, vad_filter=True, condition_on_previous_text=False)
        records = [segment_record(segment) for segment in segments]
        return "".join(record["text"] for record in records).strip(), getattr(info, "language", None), records


def load(backend: str, model: str) -> Engine:
    try:
        return Engine(backend, model)
    except WorkerError:
        raise
    except Exception as error:  # the runtime's own message is the most useful thing to show
        raise WorkerError("model", f"The speech model could not be loaded: {error}") from error


def check() -> int:
    try:
        import numpy  # noqa: F401
        import importlib.metadata as metadata

        found = {}
        for name in ("mlx-whisper", "faster-whisper"):
            try:
                found[name] = metadata.version(name)
            except metadata.PackageNotFoundError:
                pass
        if not found:
            raise WorkerError("missing", "Neither mlx-whisper nor faster-whisper is installed.")
        emit({"ok": True, "packages": found})
        return 0
    except WorkerError as error:
        emit({"ok": False, "code": error.code, "message": error.message})
        return 1
    except Exception as error:
        emit({"ok": False, "code": "missing", "message": f"The speech runtime could not be imported: {error}"})
        return 1


def prefetch(repo: str) -> int:
    from huggingface_hub import snapshot_download

    try:
        path = snapshot_download(repo_id=repo)
        emit({"ok": True, "path": path})
        return 0
    except Exception as error:
        emit({"ok": False, "code": "download", "message": f"The model could not be downloaded: {error}"})
        return 1


def serve(args: argparse.Namespace) -> int:
    try:
        engine = load(args.backend, args.model)
    except WorkerError as error:
        emit({"event": "error", "code": error.code, "message": error.message})
        return 1
    emit({"event": "ready", "backend": engine.backend, "model": engine.model})

    lines: "queue.Queue[str | None]" = queue.Queue()

    def read() -> None:
        for line in sys.stdin:
            lines.put(line)
        lines.put(None)

    threading.Thread(target=read, daemon=True).start()

    while True:
        try:
            line = lines.get(timeout=args.idle_seconds)
        except queue.Empty:
            emit({"event": "idle-stop"})
            return 0
        if line is None:
            return 0
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            continue
        request_id = request.get("id")
        if request.get("op") == "shutdown":
            return 0
        if request.get("op") != "transcribe":
            emit({"id": request_id, "ok": False, "code": "bad-request", "message": "Unknown request."})
            continue
        try:
            audio = decode(str(request.get("path", "")), args.ffmpeg)
            text, language, segments = engine.transcribe(audio, request.get("language") or None)
            emit({"id": request_id, "ok": True, "text": text, "language": language, "segments": segments})
        except WorkerError as error:
            emit({"id": request_id, "ok": False, "code": error.code, "message": error.message})
        except Exception as error:
            emit({"id": request_id, "ok": False, "code": "failed", "message": f"The recording could not be transcribed: {error}"})


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--prefetch", metavar="REPO")
    parser.add_argument("--backend", choices=[MLX, FASTER], default=MLX)
    parser.add_argument("--model", default="")
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--idle-seconds", type=float, default=300.0)
    args = parser.parse_args(argv)
    if args.check:
        return check()
    if args.prefetch:
        return prefetch(args.prefetch)
    if not args.model:
        parser.error("--model is required when serving")
    return serve(args)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
