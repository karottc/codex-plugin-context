"""Start at most one local meter per installation/profile. Hand stdio to macOS nc."""
import fcntl
import hashlib
import os
from pathlib import Path
import socket
import stat
import subprocess

ROOT = Path(__file__).resolve().parent
uid = os.getuid()
# Keep AF_UNIX paths short even with deep plugin cache and workspace paths.
directory = Path(f"/tmp/codex-context-meter-{uid}")
# CLI and desktop need to share a worker even when one drops CODEX_HOME.
cache_home, installed, _ = str(ROOT).partition("/plugins/cache/")
default_home = Path(cache_home) if installed else Path.home() / ".codex"
home = Path(os.environ.get("CODEX_HOME") or default_home).resolve()
scope = str(ROOT) + "\0" + str(home)
endpoint = str(directory / (hashlib.sha256(scope.encode()).hexdigest()[:24] + ".sock"))


def start_worker():
    # Bind before spawning. Concurrent launches can queue immediately, including
    # while Node is still loading. A stale socket is recoverable after a crash.
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
        listener.bind(endpoint)
        listener.listen(128)
        fd = listener.fileno()
        env = {key: os.environ[key] for key in ("PATH", "HOME") if key in os.environ}
        env["CODEX_HOME"] = str(home)
        try:
            subprocess.Popen(
                ["node", str(ROOT / "server.mjs"), "--shared", str(fd), endpoint],
                pass_fds=(fd,), env=env, cwd=ROOT, start_new_session=True,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        except OSError:
            os.unlink(endpoint)
            raise


def ensure_worker():
    os.umask(0o077)
    directory.mkdir(mode=0o700, exist_ok=True)
    lock = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        st = os.fstat(lock)
        if st.st_uid != uid or stat.S_IMODE(st.st_mode) != 0o700:
            raise PermissionError("Expected a user-owned private socket directory")
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            entry = os.lstat(endpoint)
            if not stat.S_ISSOCK(entry.st_mode) or entry.st_uid != uid:
                raise PermissionError("Unexpected file at the meter socket path")
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as probe:
                probe.settimeout(2)
                probe.connect(endpoint)
            return
        except FileNotFoundError:
            pass
        except ConnectionRefusedError:
            try:
                os.unlink(endpoint)
            except FileNotFoundError:
                pass
        start_worker()
    finally:
        os.close(lock)


if __name__ == "__main__":
    ensure_worker()
    # -U only connects a local Unix socket. stdin/stdout carry MCP as before.
    os.execv("/usr/bin/nc", ["nc", "-U", endpoint])
