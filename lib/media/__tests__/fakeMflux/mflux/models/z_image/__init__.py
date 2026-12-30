"""A fake of mflux's Z-Image Turbo, for tests only. It writes a 1x1 PNG and logs how it was built; it loads no model."""
import base64
import os

PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")


class _Image:
    def save(self, path):
        with open(path, "wb") as handle:
            handle.write(PNG)


class ZImageTurbo:
    def __init__(self, quantize=None):
        log = os.environ.get("FAKE_MFLUX_LOG")
        if log:
            with open(log, "a", encoding="utf-8") as handle:
                handle.write(f"init quantize={quantize}\n")

    def generate_image(self, prompt, seed, num_inference_steps, width, height):
        return _Image()
