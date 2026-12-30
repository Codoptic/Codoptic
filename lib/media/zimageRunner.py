"""
Codoptic's local picture runner for Z-Image Turbo, through mflux (MIT, https://github.com/filipstrand/mflux).

It listens on a loopback address only, answers GET /health, and answers POST /v1/images/generations with
OpenAI-shaped `data[].b64_json` PNG pictures. The model loads on the first picture, at 8-bit quantisation
(mflux's documented `quantize=8`), and one picture is made at a time. Codoptic starts it when a picture is asked for
and stops it when idle or on Stop (lib/media/localRunner.ts). Nothing here downloads a model: mflux fetches the weights
the set up step already fetched.
"""
import argparse
import base64
import json
import os
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MODEL_STEPS = 9
MAX_BODY = 64 * 1024
LOOPBACK = {"127.0.0.1", "localhost", "::1"}

_lock = threading.Lock()  # one picture at a time
_model = None


def load_model():
    """Loads mflux's Z-Image Turbo once, at 8-bit quantisation, the first time a picture is asked for."""
    global _model
    if _model is None:
        from mflux.models.z_image import ZImageTurbo  # documented import in mflux's README

        _model = ZImageTurbo(quantize=8)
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


def make_pictures(prompt, count, size):
    width, height = size_of(size)
    model = load_model()
    out = []
    with _lock:
        for index in range(count):
            image = model.generate_image(
                prompt=prompt,
                seed=index + 1,
                num_inference_steps=MODEL_STEPS,
                width=width,
                height=height,
            )
            with tempfile.TemporaryDirectory() as folder:
                path = os.path.join(folder, "picture.png")
                image.save(path)
                with open(path, "rb") as handle:
                    out.append(base64.b64encode(handle.read()).decode("ascii"))
    return out


class Handler(BaseHTTPRequestHandler):
    server_version = "CodopticZImage/1"

    def _send(self, status, body):
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/health":
            return self._send(200, {"ok": True})
        return self._send(404, {"error": {"message": "Not here."}})

    def do_POST(self):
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
        try:
            pictures = make_pictures(prompt, count, body.get("size"))
        except Exception as error:  # the message is shown to the person; no traceback is sent
            return self._send(500, {"error": {"message": f"The picture could not be made: {type(error).__name__}."}})
        return self._send(200, {"data": [{"b64_json": picture} for picture in pictures]})

    def log_message(self, fmt, *args):
        return  # no request log: prompts are the person's words


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, required=True)
    args = parser.parse_args()
    if args.host not in LOOPBACK:
        raise SystemExit("The picture program only listens on this Mac (127.0.0.1).")
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    try:
        server.serve_forever()
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
