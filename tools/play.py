#!/usr/bin/env python3
"""Serve the browser game on this computer only. No third-party dependencies."""

import argparse
import gzip
import http.client
from email.utils import parsedate_to_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
import re
import stat
import tempfile
import threading
from urllib.parse import unquote, urlsplit
import webbrowser

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
MIME = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json", ".png": "image/png", ".webp": "image/webp",
    ".jpg": "image/jpeg", ".mp3": "audio/mpeg", ".wav": "audio/wav",
    ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".woff2": "font/woff2",
    # gzip_static / brotli_static counterparts: request-time only, the served
    # Content-Type follows the logical name (X.json -> X.json.br).
    ".br": "application/octet-stream", ".gz": "application/octet-stream",
}
CODE = {".html", ".css", ".js", ".mjs"}


def open_asset(root, path):
    path = unquote(path, errors="strict")
    if path == "/src/":
        path += "index.html"
    if not path.startswith(("/src/", "/data/web/")):
        raise ValueError("outside the game")
    parts = path[1:].split("/")
    if any(not p or p.startswith(".") or "\\" in p or ":" in p or "\x00" in p for p in parts):
        raise ValueError("invalid path")
    file = root.joinpath(*parts)
    if file.suffix not in MIME or (parts[0] == "data" and file.suffix in CODE):
        raise ValueError("not a static asset")
    # Walk from the canonical root one directory at a time. No component
    # (including /src or /data/web) may be replaced with a symlink mid-open.
    if os.open in os.supports_dir_fd and hasattr(os, "O_NOFOLLOW"):
        flags = os.O_RDONLY | os.O_NOFOLLOW
        directory = os.open(root, flags | os.O_DIRECTORY)
        try:
            for part in parts[:-1]:
                child = os.open(part, flags | os.O_DIRECTORY, dir_fd=directory)
                os.close(directory)
                directory = child
            fd = os.open(parts[-1], flags | os.O_NONBLOCK, dir_fd=directory)
        finally:
            os.close(directory)
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            os.close(fd)
            raise ValueError("not a file")
        return file, os.fdopen(fd, "rb")
    return file, open_checked_file(file, windows=os.name == "nt")


def windows_handle_path(fd):
    """Resolve the actual opened handle, not a second lookup of the input name."""
    import ctypes
    from ctypes import wintypes
    import msvcrt

    get_path = ctypes.WinDLL("kernel32", use_last_error=True).GetFinalPathNameByHandleW
    get_path.argtypes = (wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD)
    get_path.restype = wintypes.DWORD
    buf = ctypes.create_unicode_buffer(32768)
    length = get_path(msvcrt.get_osfhandle(fd), buf, len(buf), 0)
    if not length:
        raise ctypes.WinError(ctypes.get_last_error())
    if length >= len(buf):
        raise ValueError("unverified handle path")
    path = buf.value
    if path.startswith("\\\\?\\UNC\\"):
        path = "\\\\" + path[8:]
    else:
        path = path.removeprefix("\\\\?\\")
    return Path(path)


def open_checked_file(file, *, windows):
    # Fallback without openat: on Windows compare the canonical name to the
    # open handle before returning any bytes, failing closed on lookup errors.
    if file.resolve(strict=True) != file or not file.is_file():
        raise ValueError("not a regular local file")
    stream = file.open("rb")
    try:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise ValueError("not a regular local file")
        if windows and windows_handle_path(stream.fileno()) != file:
            raise ValueError("unexpected handle path")
        return stream
    except Exception:
        stream.close()
        raise


class NotAcceptable(Exception):
    """An asset exists, but none of its representations can be sent."""


def encoding_weights(header):
    """RFC 9110 §12.5.3. Explicit entries override '*'; identity is a
    fallback unless explicitly weighted. Malformed weights never enable a
    coding; a duplicate explicit zero vetoes that coding.
    """
    if header is None:
        return {"br": 1, "gzip": 1, "identity": 1}
    weights = {}
    for entry in header.lower().split(","):
        name, sep, params = entry.strip().partition(";")
        name = name.strip()
        if name not in {"br", "gzip", "identity", "*"}:
            continue
        weight = 1
        if sep:
            match = re.fullmatch(r"q\s*=\s*(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)", params.strip())
            weight = float(match[1]) if match else 0
        old = weights.get(name, weight)
        weights[name] = max(old, weight) if old and weight else 0
    wildcard = weights.get("*", 0)
    # Let an allowed dynamic gzip win a tie with implicit identity.
    gz = weights.get("gzip", wildcard)
    default_identity = 0 if weights.get("*") == 0 else (gz or 1)
    return {"br": weights.get("br", wildcard), "gzip": gz,
            "identity": weights.get("identity", default_identity)}


def open_static(root, path, accept_encoding):
    """Return (file, stream, on-disk encoding). A raw source is authoritative
    during partial conversion, so we never serve a potentially stale sibling.
    """
    try:
        return (*open_asset(root, path), None)
    except FileNotFoundError:
        if not path.endswith(".json"):
            raise
        weights = encoding_weights(accept_encoding)
        variants = ((".br", "br"), (".gz", "gzip"))
        found = False
        for suffix, coding in sorted(variants, key=lambda pair: -weights[pair[1]]):
            try:
                file, stream = open_asset(root, path + suffix)
            except FileNotFoundError:
                continue
            if weights[coding]:
                return file, stream, coding
            stream.close()
            found = True
        if found:
            raise NotAcceptable
        raise


def modified_since(date, mtime):
    try:
        return int(mtime) > parsedate_to_datetime(date).timestamp()
    except (ValueError, TypeError, OverflowError, OSError):
        return True


def byte_range(header, size):
    """Return a half-open interval or reject an unsatisfiable/multiple range."""
    match = re.fullmatch(r"bytes=([0-9]{0,20})-([0-9]{0,20})", header.strip(), re.I)
    if not match or not any(match.groups()):
        raise ValueError("bad range")
    left, right = match.groups()
    if left:
        start = int(left)
        end = min(size, int(right) + 1) if right else size
    else:
        start, end = max(0, size - int(right)), size
    if not 0 <= start < end:
        raise ValueError("empty range")
    return start, end


class GameServer(ThreadingHTTPServer):
    request_queue_size = 64

    def __init__(self, port, root=ROOT):
        self.root = root.resolve(strict=True)
        super().__init__((HOST, port), GameHandler)


class GameHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 30

    def handle(self):
        try:
            super().handle()
        except (ConnectionResetError, BrokenPipeError):
            # A browser can close an idle keep-alive between two requests.
            self.close_connection = True

    def log_request(self, code="-", size="-"):
        # A scene can produce hundreds of requests. Only log server failures.
        if isinstance(code, int) and code >= 500:
            super().log_request(code, size)

    def respond(self, status, length, headers=None):
        self.send_response(status)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Odin-Local", "1")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Frame-Options", "DENY")
        if length is not None:
            self.send_header("Content-Length", str(length))
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.end_headers()

    def do_GET(self):
        # Do not accept arbitrary hostnames pointing back to the loopback port.
        hosts = self.headers.get_all("Host", [])
        if len(hosts) != 1 or hosts[0].lower() not in {
                HOST, "localhost", HOST + ":" + str(self.server.server_port),
                "localhost:" + str(self.server.server_port)}:
            return self.respond(403, 0)
        try:
            url = urlsplit(self.path)
            if url.scheme or url.netloc:
                raise ValueError("absolute URI")
            if url.path in ("/", "/src"):
                suffix = "?" + url.query if url.query else ""
                return self.respond(302, 0, {"Location": "/src/" + suffix})
            values = self.headers.get_all("Accept-Encoding")
            accept_encoding = ",".join(values) if values else None
            path, stream, encoding = open_static(self.server.root, url.path, accept_encoding)
        except NotAcceptable:
            return self.respond(406, 0, {"Vary": "Accept-Encoding"})
        except (OSError, ValueError, RuntimeError):
            return self.respond(404, 0)
        with stream:
            try:
                self.serve_file(path, stream, encoding, accept_encoding)
            except (BrokenPipeError, ConnectionResetError):
                self.close_connection = True  # browser cancelled an audio seek

    do_HEAD = do_GET

    def serve_file(self, path, stream, encoding, accept_encoding):
        info = os.fstat(stream.fileno())
        size = info.st_size
        logical = path
        if encoding:
            logical = path.with_name(path.name[: -len(path.suffix)])
        mime = MIME[logical.suffix]
        audio = mime.startswith("audio/")
        compressed = encoding
        if not encoding:
            q = encoding_weights(accept_encoding)
            if (logical.suffix in CODE | {".json"} and (size >= 1024 or not q["identity"])
                    and q["gzip"] and q["gzip"] >= q["identity"]):
                compressed = "gzip"
            elif not q["identity"]:
                return self.respond(406, 0, {"Vary": "Accept-Encoding"})
        etag = '"%x-%x-%x-%s"' % (info.st_ino, info.st_mtime_ns, size,
                                  compressed or "identity")
        headers = {"Content-Type": mime, "Last-Modified": self.date_time_string(info.st_mtime),
                   "ETag": etag, "Cache-Control": "private, no-cache", "Vary": "Accept-Encoding"}
        if compressed:
            headers["Content-Encoding"] = compressed
        if audio:
            headers["Accept-Ranges"] = "bytes"

        tags = self.headers.get("If-None-Match")
        date = self.headers.get("If-Modified-Since")
        if tags is not None:
            if any(t.strip().removeprefix("W/") in ("*", etag) for t in tags.split(",")):
                return self.respond(304, None, headers)
        elif date and not modified_since(date, info.st_mtime):
            return self.respond(304, None, headers)

        # Precompressed files share the bounded-copy path below; HEAD needs
        # only fstat. Dynamic gzip still computes the exact GET length.
        if compressed and not encoding:
            data = gzip.compress(stream.read(), compresslevel=4, mtime=0)
            self.respond(200, len(data), headers)
            if self.command != "HEAD":
                self.wfile.write(data)
            return

        status, start, end = 200, 0, size
        requested = self.headers.get("Range")
        validator = self.headers.get("If-Range")
        if self.command == "GET" and audio and requested and validator in (None, etag, headers["Last-Modified"]):
            try:
                start, end = byte_range(requested, size)
            except ValueError:
                return self.respond(416, 0, {**headers, "Content-Range": "bytes */%d" % size})
            headers["Content-Range"] = "bytes %d-%d/%d" % (start, end - 1, size)
            status = 206
        self.respond(status, end - start, headers)
        if self.command == "HEAD":
            return
        stream.seek(start)
        remaining = end - start
        while remaining:
            block = stream.read(min(remaining, 128 * 1024))
            if not block:
                self.close_connection = True
                return
            self.wfile.write(block)
            remaining -= len(block)


def selftest():
    """Use synthetic files, a temporary server and an OS-selected port."""
    with tempfile.TemporaryDirectory() as tmp, GameServer(0, Path(tmp)) as server:
        root = server.root
        (root / "src").mkdir()
        (root / "src/index.html").write_bytes(b"game")
        data = root / "data/web"
        data.mkdir(parents=True)
        raw = b'["' + b"x" * 2048 + b'"]'
        (data / "scene.json").write_bytes(raw)
        # gzip_static: the raw name is gone, only the encoded sibling exists.
        (data / "only-gz.json.gz").write_bytes(gzip.compress(raw, 9, mtime=0))
        (root / "src/game.js").write_bytes(b"//" + raw)
        (data / "clip.mp3").write_bytes(b"0123456789")
        (root / "private.json").write_bytes(b"private")
        (root / "src/.hidden.js").write_bytes(b"private")
        (root / "data/private.json").write_bytes(b"private")
        blocked = ["/data/", "/data/web/", "/src/.hidden.js", "/tools/play.py", "/private.json",
                   "/data/private.json", "/data/web/../private.json",
                   "/src/../private.json", "/src/%2e%2e%2fprivate.json",
                   "/data/web/%2e%2e/%2e%2e/private.json", "/src/..%5cprivate.json"]
        try:
            (data / "link.json").symlink_to(root / "private.json")
            blocked.append("/data/web/link.json")
            (root / "src/mount").symlink_to(root, target_is_directory=True)
            blocked.append("/src/mount/private.json")
        except OSError:
            if os.name != "nt":
                raise
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        client = http.client.HTTPConnection(*server.server_address, timeout=5)

        def request(path, status, headers=None, method="GET"):
            client.request(method, path, headers=headers or {})
            response = client.getresponse()
            body = response.read()
            assert response.status == status, (path, response.status, status)
            return response.headers, body

        try:
            assert request("/?route=gwen", 302)[0]["Location"] == "/src/?route=gwen"
            assert request("/src/", 200)[1] == b"game"
            request("/src/", 403, {"Host": "not-local.invalid"})
            for path in blocked:
                request(path, 404)
            url = "/data/web/scene.json?v=1"
            gz = {"Accept-Encoding": "br, gzip"}
            h, body = request(url, 200, gz)
            assert h["Content-Encoding"] == "gzip" and gzip.decompress(body) == raw
            assert request(url, 200, gz, "HEAD")[0]["Content-Length"] == str(len(body))
            assert gzip.decompress(request("/src/game.js", 200, gz)[1]) == b"//" + raw
            request(url, 304, {**gz, "If-None-Match": "W/" + h["ETag"]})
            request(url, 304, {"If-Modified-Since": h["Last-Modified"]})
            assert request(url, 200, {"If-None-Match": h["ETag"], "Accept-Encoding": "gzip;q=0",
                                      "If-Modified-Since": h["Last-Modified"]})[1] == raw
            # gzip_static: X.json resolves to X.json.gz and is served pre-encoded.
            url = "/data/web/only-gz.json"
            h, body = request(url, 200, gz)
            assert h["Content-Encoding"] == "gzip" and gzip.decompress(body) == raw
            assert h["Content-Type"] == "application/json"
            request(url, 406, {"Accept-Encoding": "identity"})
            url = "/data/web/clip.mp3"
            h, body = request(url, 200, method="HEAD")
            assert h["Content-Length"] == "10" and not body
            for span, expected in (("2-4", b"234"), ("8-", b"89"), ("-3", b"789"), ("9-77", b"9")):
                hdr = {"Range": "bytes=" + span, "If-Range": h["ETag"]}
                part, body = request(url, 206, hdr)
                assert body == expected and int(part["Content-Length"]) == len(body)
                assert part["Content-Range"].endswith("/10")
            assert request(url, 200, {"Range": "bytes=2-", "If-Range": '"stale"'})[1] == b"0123456789"
            for span in ("10-", "-0", "7-2", "0-1,3-4"):
                assert request(url, 416, {"Range": "bytes=" + span})[0]["Content-Range"] == "bytes */10"
        finally:
            client.close()
            server.shutdown()
            worker.join()
    print("play.py selftest PASS (local paths, gzip, validators, audio ranges)")


def running_game(port):
    """Reuse the local service only when it serves this checkout."""
    conn = http.client.HTTPConnection(HOST, port, timeout=2)
    try:
        conn.request("GET", "/src/")
        r = conn.getresponse()
        index = (ROOT / "src/index.html").read_bytes()
        return (r.status == 200 and r.getheader("X-Odin-Local") == "1"
                and r.read(len(index)+1) == index)
    except (OSError, http.client.HTTPException):
        return False
    finally:
        conn.close()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--port", type=int, default=8765, help="loopback port, 0 chooses a free port")
    ap.add_argument("--open", action="store_true", help="open the game in your browser")
    ap.add_argument("--selftest", action="store_true", help="test on a temporary loopback port")
    args = ap.parse_args()
    if args.selftest:
        return selftest()
    if not 0 <= args.port <= 65535:
        ap.error("port must be 0..65535")
    try:
        server = GameServer(args.port)
    except OSError as error:
        if args.open and args.port and running_game(args.port):
            url = "http://%s:%d/src/" % (HOST, args.port)
            print("Reusing " + url)
            webbrowser.open(url)
            return
        ap.error("cannot bind %s:%d (%s). Try --port 0" % (HOST, args.port, error))
    with server:
        url = "http://%s:%d/src/" % server.server_address
        print("Game available at %s  (Ctrl+C to stop)" % url, flush=True)
        if args.open:
            threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
