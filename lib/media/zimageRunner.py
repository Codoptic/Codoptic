"""
Codoptic's local picture runner for Z-Image Turbo, through mflux (MIT, https://github.com/filipstrand/mflux).

It listens on a loopback address only and answers GET /health and POST /v1/images/generations with OpenAI-shaped
`data[].b64_json` PNG pictures and the `seeds` used. Every request must carry the run's token (header x-codoptic-token,
from the CODOPTIC_RUNNER_TOKEN environment variable, never from the arguments), and a request with an Origin header
(a web page) is refused. The model loads once, from the folder the set-up step fetched (--model-path); the model is a
community conversion, quantised in its weights, so no quantize flag is passed. Pictures are made one at a time, all on the main
thread: MLX ties the loaded model to the thread that loaded it, so a second picture on another thread fails.
The program exits when its stdin closes, so a Codoptic that stops or crashes does not leave the model in memory.
Nothing here downloads: HF_HUB_OFFLINE is set by Codoptic.
"""
import argparse
import base64
import hmac
import json
import os
import queue
import random
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL_STEPS = 9
MAX_BODY = 64 * 1024
MAX_SEED = 2**31 - 1
LOOPBACK = {"127.0.0.1", "localhost", "::1"}

_work = queue.Queue()  # pictures waiting for the main thread, which makes them one at a time
_model = None
_model_path = None
_token = ""


def load_model():
    """Loads mflux's Z-Image Turbo once. Only the main thread calls it."""
    global _model
    if _model is None:
        from mflux.models.z_image import ZImageTurbo  # documented import in mflux's README

        _model = ZImageTurbo(model_path=_model_path)
    return _model


def size_of(text):
    """'1024x1024' -> (1024, 1024). Anything else gives the default square."""
    try:
        width, height = (int(part) for part in str(text).lower().split("x", 1))
        if 256 <= width <= 2048 and 256 <= height <= 2048:
            return width, height
    except (ValueError, TypeError):
        pass
    return 1024, 1024


def make_pictures(prompt, count, size, seed=None):
    """Returns (pictures as base64 PNG, the seeds used). With no seed, a random one, so Try again changes the picture."""
    width, height = size_of(size)
    base = seed if seed is not None else random.randrange(1, MAX_SEED - count)
    seeds = [base + index for index in range(count)]
    out = []
    model = load_model()
    for used in seeds:
        image = model.generate_image(
            prompt=prompt,
            seed=used,
            num_inference_steps=MODEL_STEPS,
            width=width,
            height=height,
        )
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "picture.png")
            image.save(path)
            with open(path, "rb") as handle:
                out.append(base64.b64encode(handle.read()).decode("ascii"))
    return out, seeds


def ask(prompt, count, size, seed):
    """Hands a request to the main thread and waits for its pictures. Raises what the main thread raised."""
    done = threading.Event()
    answer = {}
    _work.put((prompt, count, size, seed, answer, done))
    done.wait()
    if "error" in answer:
        raise answer["error"]
    return answer["pictures"]


def work_forever():
    """The main thread: loads the model with the first picture, and makes every picture itself."""
    while True:
        prompt, count, size, seed, answer, done = _work.get()
        try:
            answer["pictures"] = make_pictures(prompt, count, size, seed)
        except Exception as error:  # handed back to the request that asked
            answer["error"] = error
        finally:
            done.set()


class Handler(BaseHTTPRequestHandler):
    server_version = "CodopticZImage/1"

    def _send(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _refused(self):
        """A web page sends an Origin header; a page is never allowed to use the program. Then the token must match."""
        if self.headers.get("Origin") is not None:
            self._send(403, {"error": {"message": "Requests from a web page are refused."}})
            return True
        if not hmac.compare_digest(self.headers.get("x-codoptic-token", "") or "", _token):
            self._send(401, {"error": {"message": "The request is not from Codoptic."}})
            return True
        return False

    def do_GET(self):
        if self._refused():
            return
        if self.path == "/health":
            return self._send(200, {"ok": True})
        return self._send(404, {"error": {"message": "Not here."}})

    def do_POST(self):
        if self._refused():
            return
        if self.path != "/v1/images/generations":
            return self._send(404, {"error": {"message": "Not here."}})
        length = int(self.headers.get("content-length", "0") or 0)
        if length <= 0 or length > MAX_BODY:
            return self._send(400, {"error": {"message": "The request is empty or too large."}})
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return self._send(400, {"error": {"message": "The request is not JSON."}})
        prompt = body.get("prompt")
        if not isinstance(prompt, str) or not prompt.strip() or len(prompt) > 4000:
            return self._send(400, {"error": {"message": "The prompt is missing or too long."}})
        count = body.get("n", 1)
        count = count if isinstance(count, int) and 1 <= count <= 4 else 1
        seed = body.get("seed")
        seed = seed if isinstance(seed, int) and 0 <= seed <= MAX_SEED - 8 else None
        try:
            pictures, seeds = ask(prompt, count, body.get("size"), seed)
        except Exception as error:  # the message is shown to the person; no traceback is sent
            return self._send(500, {"error": {"message": f"The picture could not be made: {type(error).__name__}."}})
        return self._send(200, {"data": [{"b64_json": picture} for picture in pictures], "seeds": seeds})

    def log_message(self, fmt, *args):
        return  # no request log: prompts are the person's words


def watch_parent():
    """Reads stdin until it closes, which happens when Codoptic stops or crashes; then this program ends."""
    try:
        sys.stdin.buffer.read()
    finally:
        os._exit(0)


def main():
    global _token, _model_path
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    parser.add_argument("--model-path", required=True)
    args = parser.parse_args()
    if args.host not in LOOPBACK:
        raise SystemExit("The picture program only listens on this Mac (127.0.0.1).")
    _token = os.environ.get("CODOPTIC_RUNNER_TOKEN", "")
    if len(_token) < 32:
        raise SystemExit("The picture program needs its run token from Codoptic.")
    if not os.path.isdir(args.model_path):
        raise SystemExit("The picture model is not in the folder Codoptic gave.")
    _model_path = args.model_path
    threading.Thread(target=watch_parent, daemon=True).start()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        work_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
