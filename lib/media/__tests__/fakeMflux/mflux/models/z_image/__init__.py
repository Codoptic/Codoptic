"""A fake of mflux's Z-Image Turbo, for tests only. It writes a 1x1 PNG and logs how it was built; it loads no model."""
import base64
import os
import threading
import time

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")


def _log(line):
    log = os.environ.get("FAKE_MFLUX_LOG")
    if log:
        with open(log, "a", encoding="utf-8") as handle:
            handle.write(line + "\n")


class _Image:
    def save(self, path):
        with open(path, "wb") as handle:
            handle.write(PNG)


class ZImageTurbo:
    def __init__(self, quantize=None, model_path=None):
        _log(f"init model_path={model_path} quantize={quantize}")
        self._thread = threading.current_thread()  # the object: thread numbers are used again
        time.sleep(float(os.environ.get("FAKE_MFLUX_LOAD_SECONDS", "0")))

    def generate_image(self, prompt, seed, num_inference_steps, width, height):
        # As the real one: MLX keeps its GPU stream on the thread that loaded the model, and any other thread is refused.
        if threading.current_thread() is not self._thread:
            raise RuntimeError("There is no Stream(gpu, 0) in current thread.")
        _log(f"seed={seed} size={width}x{height}")
        time.sleep(float(os.environ.get("FAKE_MFLUX_PICTURE_SECONDS", "0")))
        return _Image()
