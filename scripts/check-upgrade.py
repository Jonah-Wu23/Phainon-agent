import asyncio
import hashlib
import json
import os
import re
import secrets
import shutil
import ssl
import subprocess
from pathlib import Path

import httpx
import trustme
from aiohttp import web

ROOT = Path(__file__).resolve().parents[1]
OLD = ROOT / ".tmp/upgrade-from"
CHANNEL = "https://localhost:18443"
REPO = "Jonah-Wu23/Phainon-agent"


def version(root):
    return json.loads((root / "desktop/package.json").read_text("utf8"))["version"]


def check_source(ref):
    def git(*args):
        return subprocess.check_output(["git", *args], cwd=OLD, encoding="utf8").strip()

    if not re.fullmatch("[0-9a-f]{64}", ref):
        raise ValueError("必须指定完整提交 SHA")
    subprocess.run(["git", "clone", "--no-checkout", "--no-hardlinks", ROOT, OLD], check=True)
    subprocess.run(["git", "switch", "--detach", ref], cwd=OLD, check=True)
    if git("rev-parse", "HEAD") != ref:
        raise ValueError("旧版检出与审核的提交不符")
    tag = "v" + version(OLD)
    git("merge-base", "--is-ancestor", tag, ref)
    if git("diff", "--name-only", tag, ref) != "desktop/src-tauri/src/updater.rs":
        raise ValueError("隔离旧版包含其他文件改动")
    print("隔离旧版", tag, ref, "候选版", version(ROOT), os.environ["GITHUB_SHA"])


def build_pair(work, ca):
    cli = ["node", str(ROOT / "desktop/node_modules/@tauri-apps/cli/tauri.js")]
    # 临时 TLS 证书仅供隔离旧版编译。私钥留在当前 Python 进程。
    cert = work / "channel.crt"
    ca.cert_pem.write_to_path(cert)
    key = work / "upgrade.key"
    password = secrets.token_hex(24)
    generated = subprocess.run([*cli, "signer", "generate", "--ci", "-p", password, "-w", key],
                               capture_output=True)
    if generated.returncode:
        raise RuntimeError(f"生成临时签名失败，退出码 {generated.returncode}")
    public = key.with_suffix(".key.pub").read_text("utf8").strip()
    packages = []
    for root in (OLD, ROOT):
        desktop = root / "desktop"
        if root == OLD:
            subprocess.run(["npm.cmd", "ci"], cwd=desktop, check=True)
            subprocess.run(["npm.cmd", "run", "build"], cwd=desktop, check=True)
        subprocess.run(["pwsh", "-NoProfile", "-File", "scripts/build-sidecar.ps1"],
                       cwd=root, check=True)
        # 使用仓库内可分发的资源和独立签名密钥，保留版本验签要求。
        updater = {"pubkey": public, "requireSignedVersion": True}
        if root == OLD:
            updater["endpoints"] = [CHANNEL + "/latest.json"]
        config = {
            "build": {"beforeBuildCommand": None}, "plugins": {"updater": updater},
            "bundle": {"createUpdaterArtifacts": True, "resources": {
                "resources/sidecar/phainon-agent-sidecar/": "sidecar/", "../dist/mobile/": "mobile/",
            }},
        }
        overlay = work / "channel.json"
        overlay.write_text(json.dumps(config), "utf8")
        target = work / "target"
        env = dict(os.environ, CARGO_TARGET_DIR=str(target),
                   TAURI_SIGNING_PRIVATE_KEY=str(key), TAURI_SIGNING_PRIVATE_KEY_PASSWORD=password)
        if root == OLD:
            env["UPGRADE_CA"] = str(cert)
        subprocess.run([*cli, "build", "--config", overlay, "--bundles", "nsis", "--ci"],
                       cwd=desktop, env=env, check=True)
        name = f"Phainon_{version(root)}_x64-setup.exe"
        package = target / "release/bundle/nsis" / name
        for file in (package, package.with_suffix(".exe.sig")):
            shutil.copyfile(file, work / file.name)
        packages.append(work / name)
    return packages


def public_installer(work, tag):
    name = f"Phainon_{tag[1:]}_x64-setup.exe"
    release = httpx.get(f"https://api.github.com/repos/{REPO}/releases/tags/{tag}",
                        timeout=30).raise_for_status().json()
    asset, = [entry for entry in release["assets"] if entry["name"] == name]
    if release["draft"] or release["prerelease"] or release["tag_name"] != tag:
        raise ValueError("需要公开正式版")
    package = work / name
    with httpx.stream("GET", f"https://github.com/{REPO}/releases/download/{tag}/{name}",
                      follow_redirects=True, timeout=120) as reply, package.open("xb") as out:
        if reply.status_code != 200:
            raise RuntimeError(f"下载正式包失败 HTTP {reply.status_code}")
        for part in reply.iter_bytes():
            out.write(part)
    with package.open("rb") as file:
        if "sha256:" + hashlib.file_digest(file, "sha256").hexdigest() != asset["digest"]:
            raise ValueError("旧版安装包散列错误")
    return package


async def channel(ca, package, offsets):
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ca.issue_cert("localhost").configure_cert(tls)
    current = version(ROOT)
    path = f"/releases/download/v{current}/{package.name}"
    size = package.stat().st_size
    signature = package.with_suffix(".exe.sig").read_text("utf8").strip()

    async def manifest(request):
        return web.json_response({"version": current, "bytes": size, "platforms": {
            "windows-x86_64": {"signature": signature, "url": CHANNEL + path}}})

    async def download(request):
        start = request.http_range.start or 0
        offsets.append(start)
        headers = {"Accept-Ranges": "bytes", "Content-Length": str(size - start)}
        if start:
            headers["Content-Range"] = f"bytes {start}-{size - 1}/{size}"
        response = web.StreamResponse(status=206 if start else 200, headers=headers)
        await response.prepare(request)
        with package.open("rb") as file:
            file.seek(start)
            while chunk := file.read(256 * 1024):
                await response.write(chunk)
                await asyncio.sleep(0.018)
        return response

    app = web.Application()
    app.router.add_get("/latest.json", manifest)
    app.router.add_get(path, download)
    runner = web.AppRunner(app, access_log=None, handler_cancellation=True)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", 18443, ssl_context=tls).start()
    return runner


def prepare(work, installer, data):
    target = work / "Phainon"
    subprocess.run([installer, "/S", f"/D={target}"], check=True, timeout=240)
    project = work / "phainon-upgrade"
    project.mkdir()
    requests = [
        {"id": "open", "method": "conversation.open", "params": {"project_path": str(project)}},
        {"id": "end", "method": "app.shutdown"},
    ]
    payload = "".join(json.dumps(row) + "\n" for row in requests)
    env = dict(os.environ, PHAINON_APP_DATA=str(data), PHAINON_BUNDLED_ASSETS=str(target / "assets"),
               PHAINON_MOBILE_DIST=str(target / "mobile"))
    result = subprocess.run([target / "sidecar/phainon-agent-sidecar.exe"], cwd=target, env=env,
                            input=payload.encode(), stdout=subprocess.PIPE, check=True, timeout=90)
    opened, = [row for row in map(json.loads, result.stdout.splitlines()) if row.get("id") == "open"]
    if not opened.get("result", {}).get("conversation_id"):
        raise RuntimeError("已安装的旧版未创建会话")
    return target / "phainon-desktop.exe"


async def exercise(work, installer, old_version, offsets):
    data = Path(os.environ["LOCALAPPDATA"]) / "PhainonAgent"
    if data.exists():
        raise RuntimeError("验收需要无既有数据的独立 Windows 运行器")
    exe = prepare(work, installer, data)
    script = ROOT / "scripts/check-upgrade-window.ps1"
    args = ["pwsh", "-NoProfile", "-File", script, "-Exe", exe, "-OldVersion", old_version,
            "-NewVersion", version(ROOT)]
    if offsets is not None:
        args.append("-Isolated")
    await asyncio.to_thread(subprocess.run, args, check=True, timeout=750)
    if offsets is not None:
        size = int((work / "resume-offset").read_text("utf8"))
        if offsets != [0, size, 0]:
            raise RuntimeError(f"实际 HTTP 请求位置错误 {offsets}, 预期续传位置 {size}")
        print("服务器已核实续传位置和重新下载", offsets)


async def main():
    if (os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted"
            or os.environ.get("RUNNER_OS") != "Windows" or os.environ.get("GITHUB_REPOSITORY") != REPO):
        raise RuntimeError("仅支持本仓库的 GitHub 临时 Windows 环境")
    ref = os.environ["UPGRADE_FROM"]
    work = Path(os.environ["RUNNER_TEMP"]) / "phainon-upgrade"
    work.mkdir()
    if re.fullmatch(r"v\d+\.\d+\.\d+", ref):
        await exercise(work, public_installer(work, ref), ref[1:], None)
        return
    check_source(ref)
    ca = trustme.CA()
    old, new = build_pair(work, ca)
    offsets = []
    runner = await channel(ca, new, offsets)
    try:
        await exercise(work, old, version(OLD), offsets)
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    asyncio.run(main())
