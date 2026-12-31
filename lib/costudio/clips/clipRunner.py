"""
Codoptic's clip runner for "Make a real clip": one still and a sentence become a short moving clip, with the FastWan 2.2 TI2V 5B
model through mlx-video (MIT, https://github.com/Blaizzy/mlx-video). It makes one clip and exits.

It prints lines the app reads, and ignores every other line:
  PROGRESS <fraction 0 to 1> <plain words>
  DONE <file> <frames kept>
  FAILED <plain words>

The model's first 4 frames are the still itself, so they are dropped, and the colours are matched to the still before the file is
written (per colour channel, gain kept between 0.5 and 1.4). The program ends when its stdin closes, so a Codoptic that stops or
crashes does not leave the model in memory. Nothing here downloads: HF_HUB_OFFLINE is set by Codoptic. Only the standard library is
imported at the top; the model, numpy and ffmpeg are imported when a clip is made, so the pure parts can be checked without them.
"""
import argparse
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import types

DROP = 4  # the first frames are the still itself
EDGE = 8  # the model can leave a thin line along an edge, so this many pixels are cut from each side
FPS = 24
STEPS = 3  # the distilled model's steps
SIZES = {(832, 480), (480, 832), (640, 640)}
MIN_FRAMES = 9
MAX_FRAMES = 121
MAX_PROMPT = 4000
TOKENIZER = 'google/umt5-xxl'
SIGMAS = [1.0, 0.757, 0.522, 0.0]
PROGRAM_STAND_INS = ['mlx_vlm', 'mlx_vlm.models', 'mlx_vlm.models.gemma3', 'mlx_vlm.models.gemma3.config', 'mlx_vlm.models.gemma3.language', 'mlx_vlm.models.base', 'mlx_vlm.models.cache']


def frames_for(seconds):
    """The frames to ask for: the shot's seconds at 24 a second, plus the frames dropped, as 4n+1, at most 121."""
    wanted = int(round(float(seconds) * FPS)) + DROP
    n = max(2, -(-(wanted - 1) // 4))
    return min(MAX_FRAMES, 4 * n + 1)


def check_args(args):
    """Returns the plain reason the arguments cannot be used, or None."""
    if (args.width, args.height) not in SIZES:
        return 'The clip size is not one Codoptic makes.'
    if args.frames % 4 != 1 or not (MIN_FRAMES <= args.frames <= MAX_FRAMES):
        return 'The clip length is not one Codoptic makes.'
    if not os.path.isdir(args.model_dir):
        return 'The clip model is not in the folder Codoptic gave.'
    if not os.path.isdir(args.tokenizer_dir):
        return 'The tokenizer files are not in the folder Codoptic gave.'
    if not os.path.isfile(args.picture):
        return 'The still for the clip is missing.'
    if not args.prompt.strip() or len(args.prompt) > MAX_PROMPT:
        return 'The words for the clip are missing or too long.'
    if args.seed < 0:
        return 'The seed for the clip is not valid.'
    return None


def one_line(words):
    return " ".join(str(words).split())


def say(fraction, words):
    print(f"PROGRESS {fraction:.3f} {one_line(words)}", flush=True)


def fail(words):
    print(f"FAILED {one_line(words)}", flush=True)
    raise SystemExit(1)


def plain_error(error):
    if isinstance(error, MemoryError):
        return 'This Mac ran out of memory while making the clip. Close other apps and try again.'
    if isinstance(error, ImportError):
        return 'The clip program is not complete. Set it up again.'
    return 'The clip could not be made. Try again.'


class DmdScheduler:
    """The distilled model guesses the clean clip at once; new noise is mixed in before the next, smaller step."""

    def __init__(self, num_train_timesteps=1000):
        self.n = num_train_timesteps

    def set_timesteps(self, steps, shift=1.0):
        self.sigmas = SIGMAS
        self.i = 0
        self.timesteps = MX.array([s * self.n for s in SIGMAS[:-1]])

    def step(self, v, t, x):
        s, nxt = self.sigmas[self.i], self.sigmas[self.i + 1]
        self.i += 1
        # Drawing the frames comes after the last step and takes most of the time, so the bar leaves room for it.
        say(0.2 + 0.2 * self.i / STEPS, 'Drawing the frames. This is the longest part.' if self.i == STEPS else f'Making the clip, step {self.i} of {STEPS}.')
        clean = x - s * v
        return clean if nxt == 0 else (1 - nxt) * clean + nxt * MX.random.normal(x.shape)

    def reset(self):
        self.i = 0


MX = None


def stand_in(name):
    """An empty module for a package the other model imports and this one never uses."""
    module = types.ModuleType(name)

    def missing(attr):
        if attr.startswith('__'):
            raise AttributeError(attr)
        return type(attr, (), {})

    module.__getattr__ = missing
    return module


def use_local_tokenizer(folder):
    """mlx-video asks for the tokenizer by its name on Hugging Face. It is given the folder the set-up fetched, so it needs no network."""
    from transformers import AutoTokenizer

    by_name = AutoTokenizer.from_pretrained

    def from_folder(name, *args, **kwargs):
        return by_name(folder if name == TOKENIZER else name, *args, **kwargs)

    AutoTokenizer.from_pretrained = from_folder


def load_program(tokenizer_dir):
    """Imports mlx-video's Wan 2.2 generator, with the stand-ins its other model needs, and the 3-step scheduler."""
    global MX
    for name in PROGRAM_STAND_INS:
        sys.modules[name] = stand_in(name)
    import mlx.core as mx
    import mlx_video.models.wan_2.generate as generate_module
    import mlx_video.models.wan_2.scheduler as scheduler_module

    MX = mx
    use_local_tokenizer(tokenizer_dir)
    scheduler_module.FlowUniPCScheduler = generate_module.FlowUniPCScheduler = DmdScheduler
    return generate_module.generate_video


def ffmpeg_exe():
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return 'ffmpeg'


def colour_match(still, clip, out, size):
    """Matches the clip's colours to the still, after dropping the still's own frames and the edges. Returns the frames kept."""
    import numpy as np

    ffmpeg = ffmpeg_exe()
    width, height = 320, 180

    def frames(source, one=False):
        cmd = [ffmpeg, '-v', 'error', '-i', source]
        if one:
            cmd += ['-frames:v', '1']
        cmd += ['-vf', f'scale={width}:{height},format=rgb24', '-f', 'rawvideo', '-']
        raw = subprocess.run(cmd, capture_output=True, stdin=subprocess.DEVNULL, check=True).stdout
        return np.frombuffer(raw, np.uint8).reshape(-1, height, width, 3).astype(np.float32)

    still_pixels = frames(still, one=True)[0].reshape(-1, 3)
    clip_pixels = frames(clip)
    kept = clip_pixels.shape[0] - DROP
    moving = clip_pixels[DROP:].reshape(-1, 3)
    gain = np.clip(still_pixels.std(0) / np.maximum(moving.std(0), 1), 0.5, 1.4)
    offset = still_pixels.mean(0) - gain * moving.mean(0)

    def channel(i):
        return f"clip({gain[i]:.4f}*val+({offset[i]:.2f}),0,255)"

    lut = f"format=rgb24,lutrgb=r='{channel(0)}':g='{channel(1)}':b='{channel(2)}'"
    subprocess.run(
        [ffmpeg, '-v', 'error', '-y', '-i', clip, '-vf', f"trim=start_frame={DROP},setpts=PTS-STARTPTS,crop=iw-2*{EDGE}:ih-2*{EDGE},scale={size[0]}:{size[1]}:flags=lanczos,{lut},format=yuv420p", '-c:v', 'libx264', '-crf', '16', out],
        check=True,
        stdin=subprocess.DEVNULL,
    )
    return kept


def make_clip(args):
    """Makes the clip into args.out. The file is written only after the colours are matched. Returns the frames kept."""
    say(0.02, 'Loading the clip model. The first clip after a restart is the slowest.')
    generate_video = load_program(args.tokenizer_dir)
    work = tempfile.mkdtemp(prefix='codoptic-clip-')
    try:
        raw = os.path.join(work, 'raw.mp4')
        say(0.1, 'Making the clip.')
        generate_video(
            model_dir=args.model_dir,
            prompt=args.prompt,
            image=args.picture,
            negative_prompt='',
            width=args.width,
            height=args.height,
            num_frames=args.frames,
            steps=STEPS,
            guide_scale=1.0,
            shift=5.0,
            seed=args.seed,
            output_path=raw,
            scheduler='unipc',
            tiling='aggressive',
        )
        say(0.9, 'Matching the colours to the picture.')
        matched = os.path.join(work, 'matched.mp4')
        kept = colour_match(args.picture, raw, matched, (args.width, args.height))
        shutil.move(matched, args.out)
        return kept
    finally:
        shutil.rmtree(work, ignore_errors=True)


def watch_stdin():
    """Reads stdin until it closes, which happens when Codoptic stops or crashes; then this program ends."""
    try:
        sys.stdin.buffer.read()
    finally:
        os._exit(0)


def parse_args(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument('--model-dir', required=True)
    parser.add_argument('--tokenizer-dir', required=True)
    parser.add_argument('--picture', required=True)
    parser.add_argument('--prompt', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--width', type=int, required=True)
    parser.add_argument('--height', type=int, required=True)
    parser.add_argument('--frames', type=int, required=True)
    parser.add_argument('--seed', type=int, required=True)
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    problem = check_args(args)
    if problem:
        fail(problem)
    threading.Thread(target=watch_stdin, daemon=True).start()
    try:
        kept = make_clip(args)
    except SystemExit:
        raise
    except Exception as error:
        traceback_text = repr(error)
        print(traceback_text, file=sys.stderr, flush=True)
        fail(plain_error(error))
    print(f"DONE {args.out} {kept}", flush=True)


if __name__ == '__main__':
    main()
