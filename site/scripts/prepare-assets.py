from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[2]
PHOTO = Path(r"E:/Photo/白厄/官图")
PROMO = ROOT / "output/promo-video"
OUT = ROOT / "site/public"
CACHE = ROOT / "site/.cache"
ART = OUT / "art"
MEDIA = OUT / "media"
PET = OUT / "pet"
TEXTURES = OUT / "textures"
FONTS = OUT / "fonts"
AVATAR_SOURCE = PROMO / "promo-app/public/avatars"

FFMPEG = shutil.which("ffmpeg") or os.environ.get("FFMPEG")
FFPROBE = shutil.which("ffprobe") or os.environ.get("FFPROBE")

if not FFMPEG:
    raise RuntimeError("ffmpeg not found; set FFMPEG")

for folder in (ART, ART / "avatars", MEDIA, PET, PET / "still", TEXTURES, FONTS, CACHE):
    folder.mkdir(parents=True, exist_ok=True)


def run(args: list[str]) -> None:
    print("  " + " ".join(str(a) for a in args[:5]) + (" …" if len(args) > 5 else ""))
    result = subprocess.run([str(a) for a in args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode != 0:
        raise RuntimeError("command failed: " + " ".join(str(a) for a in args) + "\n" + result.stderr[-4000:])


def image_variants() -> None:
    art = json.loads((ROOT / "site/src/art.json").read_text(encoding="utf-8"))
    for item in art:
        source = PHOTO / item["source"]
        if not source.exists():
            raise FileNotFoundError(source)
        image = ImageOps.exif_transpose(Image.open(source)).convert("RGB")
        for width in (960, 1600, 2400):
            height = round(image.height * width / image.width)
            resized = image.resize((width, height), Image.Resampling.LANCZOS)
            name = item["id"] + "-" + str(width)
            resized.save(ART / (name + ".webp"), "WEBP", quality=84, method=6)
            resized.save(ART / (name + ".avif"), "AVIF", quality=56, speed=6)
        print("art", item["id"], image.size)


def finale_art() -> None:
    source = PHOTO / "0kq3qo82g7sk73tg79wu068kuccr1bp.png"
    image = ImageOps.exif_transpose(Image.open(source)).convert("RGBA")
    for width in (960, 1600, 2048):
        height = round(image.height * width / image.width)
        resized = image.resize((width, height), Image.Resampling.LANCZOS)
        name = "winged-clean-" + str(width)
        resized.save(ART / (name + ".webp"), "WEBP", quality=84, method=6)
    print("finale art", image.size)


def avatars() -> None:
    for source in sorted(AVATAR_SOURCE.glob("*.png")):
        image = Image.open(source).convert("RGBA").resize((88, 88), Image.Resampling.LANCZOS)
        image.save(ART / "avatars" / (source.stem + ".webp"), "WEBP", quality=88, method=6)
    print("avatars", len(list((ART / "avatars").glob("*.webp"))))


def poster(video: Path, name: str, seek: float, width: int, height: int) -> None:
    target = CACHE / (name + ".png")
    run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-ss", str(seek), "-i", video,
         "-frames:v", "1", "-vf", "scale=" + str(width) + ":" + str(height) + ":flags=lanczos", target])
    Image.open(target).convert("RGB").save(MEDIA / (name + ".webp"), "WEBP", quality=84, method=6)


def video() -> None:
    source = PROMO / "out/promo-v2-fast-open.mp4"
    run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", source,
         "-vf", "scale=1920:1080:flags=lanczos", "-c:v", "libx264", "-preset", "medium",
         "-crf", "27", "-maxrate", "2100k", "-bufsize", "4200k", "-pix_fmt", "yuv420p",
         "-profile:v", "high", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", MEDIA / "promo-v2.mp4"])

    clips = [
        ("pre34.mp4", "pre34.mp4", "960:720:flags=lanczos", "24"),
        ("v36_khaslana.mp4", "v36_khaslana.mp4", "960:720:flags=lanczos", "24"),
        ("pixel-scroll.mp4", "pixel-scroll.mp4", "960:1080:flags=neighbor", "23"),
        ("pixel-gears-owls.mp4", "pixel-gears-owls.mp4", "960:1080:flags=neighbor", "24"),
    ]
    for source_name, target_name, scale, crf in clips:
        source_path = PROMO / "capture/clips" / source_name
        run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", source_path,
             "-vf", "scale=" + scale, "-c:v", "libx264", "-preset", "slow", "-crf", crf,
             "-pix_fmt", "yuv420p", "-profile:v", "high", "-an", "-movflags", "+faststart", MEDIA / target_name])

    run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", PROMO / "audio/voice/line03_dawn.wav",
         "-c:a", "libopus", "-b:a", "96k", "-vbr", "on", MEDIA / "line03_dawn.opus"])
    run([FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", PROMO / "audio/voice/line03_dawn.wav",
         "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", MEDIA / "line03_dawn.m4a"])

    poster(PROMO / "capture/clips/pre34.mp4", "pre34-poster", 1.0, 960, 720)
    poster(PROMO / "capture/clips/v36_khaslana.mp4", "v36-poster", 1.0, 960, 720)
    poster(PROMO / "capture/clips/pixel-scroll.mp4", "pixel-scroll-poster", 1.0, 960, 1080)
    poster(PROMO / "capture/clips/pixel-gears-owls.mp4", "pixel-gears-poster", 1.0, 960, 1080)
    poster(source, "promo-poster", 48, 1600, 900)
    art = Image.open(PROMO / "out/qa-v2/S01-110.png").convert("RGB")
    art.resize((1600, 900), Image.Resampling.LANCZOS).save(MEDIA / "promo-poster-art.webp", "WEBP", quality=86, method=6)

    (MEDIA / "promo-v2.zh.vtt").write_text(
        "WEBVTT\n\n"
        "00:00:04.500 --> 00:00:09.400\n"
        "好，这事交给古代机械盯着，你先歇会儿，有动静我喊你。\n\n"
        "00:00:24.467 --> 00:00:29.567\n"
        "改动和测试我都看过了，采样率那处报错已经修干净，随时能用。\n\n"
        "00:00:34.467 --> 00:00:40.367\n"
        "好久不见，搭档。长夜已经过去，接下来也一起走吧。\n",
        encoding="utf-8",
    )


def pets() -> None:
    source = ROOT / "assets/characters/phainon/pixel/composer_pet"
    shutil.copy2(source / "manifest.json", PET / "manifest.json")
    for gif in source.glob("*.gif"):
        shutil.copy2(gif, PET / gif.name)
        image = Image.open(gif)
        image.seek(0)
        image.convert("RGBA").save(PET / "still" / (gif.stem + ".webp"), "WEBP", quality=92, method=6)
    print("pet gifs", len(list(PET.glob("*.gif"))))


def textures() -> None:
    skill = Path.home() / ".agents/skills/mg-styles-15/assets/textures"
    paper = Image.open(skill / "paper/Paper001_4K_color.jpg").convert("RGB")
    ratio = 1600 / paper.width
    paper.resize((1600, round(paper.height * ratio)), Image.Resampling.LANCZOS).save(TEXTURES / "paper.webp", "WEBP", quality=82, method=6)
    grain = Image.open(skill / "grain/grain_fine_2048.png").convert("RGB")
    grain.resize((512, 512), Image.Resampling.LANCZOS).save(TEXTURES / "grain.webp", "WEBP", quality=70, method=6)


def fonts() -> None:
    sources = {
        "source-han-serif-sc": ROOT / "desktop/src/shared/font-files/SourceHanSerifSC-VF.otf.woff2",
        "source-han-sans-sc": ROOT / "desktop/src/shared/font-files/SourceHanSansSC-VF.otf.woff2",
        "wenkai-gb": ROOT / "desktop/src/shared/font-files/LXGWWenKaiGB-Regular.ttf",
        "sarasa-mono-sc": ROOT / "desktop/src/shared/font-files/SarasaMonoSC-Regular.ttf",
    }
    text_files = [ROOT / "site/index.html", ROOT / "site/src/art.json"]
    for path in (ROOT / "site/src").glob("*.ts"):
        if path.name != "artworks.ts":
            text_files.append(path)
    charset = set("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz")
    charset.update("…·—⌄✳✓↑←→《》「」“”‘’；：，。！？、（）【】~%+&/\\|")
    for path in text_files:
        charset.update(path.read_text(encoding="utf-8"))
    text_file = CACHE / "font-chars.txt"
    text_file.write_text("".join(sorted(charset)), encoding="utf-8")
    for name, source in sources.items():
        if not source.exists():
            raise FileNotFoundError(source)
        target = FONTS / (name + ".woff2")
        run([sys.executable, "-m", "fontTools.subset", source, "--output-file=" + str(target),
             "--flavor=woff2", "--text-file=" + str(text_file), "--layout-features=kern,liga,locl",
             "--no-hinting", "--desubroutinize"])
        print("font", name, round(target.stat().st_size / 1024), "KB")


def boot_font() -> None:
    source = ROOT / "desktop/src/shared/font-files/SourceHanSerifSC-VF.otf.woff2"
    target = FONTS / "boot-serif.woff2"
    run([sys.executable, "-m", "fontTools.subset", source, "--output-file=" + str(target),
         "--flavor=woff2", "--text=白厄", "--layout-features=kern,liga,locl",
         "--no-hinting", "--desubroutinize"])
    print("boot font", round(target.stat().st_size / 1024, 1), "KB")


def main() -> None:
    print("images")
    image_variants()
    finale_art()
    avatars()
    print("videos")
    video()
    print("pets")
    pets()
    print("textures")
    textures()
    print("fonts")
    fonts()
    boot_font()
    total = sum(path.stat().st_size for path in OUT.rglob("*") if path.is_file())
    print("site/public", round(total / 1024 / 1024, 2), "MB")


if __name__ == "__main__":
    main()
