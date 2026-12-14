"""Offline contracts: python3 tools/test_play_http.py (synthetic assets only)."""
import gzip
import http.client
import importlib.util
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("play", Path(__file__).with_name("play.py"))
play = importlib.util.module_from_spec(spec)
spec.loader.exec_module(play)


class HTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.server = play.GameServer(0, Path(tmp.name))
        cls.addClassCleanup(cls.server.server_close)
        src = cls.server.root / "src"
        src.mkdir()
        (src / "dual.json.br").write_bytes(bytes.fromhex("8b00807b7d03"))  # {}
        (src / "dual.json.gz").write_bytes(gzip.compress(b"{}", mtime=0))
        (src / "only.json").write_bytes(b"[]")
        (src / "big.json").write_bytes(b"[]" + b" " * 2048)
        (src / "clip.mp3").write_bytes(b"0123456789")
        thread = threading.Thread(target=cls.server.serve_forever, args=(0.03,), daemon=True)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.server.shutdown)

    def request(self, name, status=200, encoding="identity", method="GET", **extra):
        client = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        try:
            client.request(method, "/src/" + name, headers={"Accept-Encoding": encoding, **extra})
            response = client.getresponse()
            body = response.read()
            self.assertEqual(response.status, status)
            self.assertEqual(response.headers["Vary"], "Accept-Encoding")
            if method == "HEAD" or status == 304:
                self.assertEqual(body, b"")
            return response.headers, body
        finally:
            client.close()

    def test_weighted_selection(self):
        for value, expected in [
            ("br;q=0.25, gzip;q=0.9", "gzip"), ("gzip, br", "br"),
            ("*;q=1, br;q=0", "gzip"), ("*;q=0, BR; Q=0.123", "br"),
            ("*;q=1, br;q=bad", "gzip"), ("br;q=0.9, gzip;q=0.1", "br"),
        ]:
            with self.subTest(value=value):
                h, body = self.request("dual.json", encoding=value)
                self.assertEqual(h["Content-Encoding"], expected)
                self.assertEqual(h["Content-Type"], "application/json")
                if expected == "gzip":
                    self.assertEqual(gzip.decompress(body), b"{}")

    def test_absent_header_and_repeated_codings(self):
        self.assertGreater(play.encoding_weights(None)["br"], 0)
        self.assertEqual(play.encoding_weights("")["br"], 0)
        for header in ("br,br;q=0,*", "br;q=0,br,*"):
            h, _ = self.request("dual.json", encoding=header)
            self.assertEqual(h["Content-Encoding"], "gzip")

    def test_identity_and_exclusions(self):
        self.request("dual.json", 406, "br;q=0,gzip;q=0")
        self.request("dual.json", 406, "")
        self.request("only.json", 406, "*;q=0")
        self.request("only.json", 406, "identity;q=0,br")
        self.request("only.json", 200, "*;q=0,identity;q=0.5")
        h, body = self.request("big.json", encoding="identity;q=1, gzip;q=0.2")
        self.assertNotIn("Content-Encoding", h)
        self.assertTrue(body.startswith(b"[]"))
        h, body = self.request("big.json", encoding="gzip,identity;q=0")
        self.assertEqual(h["Content-Encoding"], "gzip")
        self.assertTrue(gzip.decompress(body).startswith(b"[]"))

    def test_precompressed_metadata_only(self):
        h, body = self.request("dual.json", encoding="br")
        other, _ = self.request("dual.json", encoding="gzip", **{"If-None-Match": h["ETag"]})
        self.assertNotEqual(other["ETag"], h["ETag"])
        original = play.open_asset
        reads = []

        def probe(*args):
            file, stream = original(*args)
            read = stream.read

            def record(*params):
                reads.append(params)
                return read(*params)

            stream.read = record
            return file, stream

        with patch.object(play, "open_asset", probe):
            meta, _ = self.request("dual.json", encoding="br", method="HEAD", Range="bytes=2-")
            self.assertEqual(meta["Content-Length"], str(len(body)))
            self.assertEqual(meta["ETag"], h["ETag"])
            self.request("dual.json", 304, "br", **{"If-None-Match": h["ETag"]})
        self.assertEqual(reads, [])

    def test_get_only_ranges(self):
        h, body = self.request("clip.mp3", 206, Range="bytes=3-5")
        self.assertEqual(body, b"345")
        self.assertEqual(h["Content-Range"], "bytes 3-5/10")
        h, _ = self.request("clip.mp3", 416, Range="bytes=15-")
        self.assertEqual(h["Content-Range"], "bytes */10")
        for span in ("bytes=3-5", "bytes=15-"):
            h, _ = self.request("clip.mp3", method="HEAD", Range=span)
            self.assertEqual(h["Content-Length"], "10")
            self.assertNotIn("Content-Range", h)

    def test_opened_handle_recheck(self):
        path = self.server.root / "src" / "only.json"
        with patch.object(play, "windows_handle_path", return_value=path) as resolve:
            with play.open_checked_file(path, windows=True) as stream:
                resolve.assert_called_once_with(stream.fileno())
                self.assertEqual(stream.read(), b"[]")
        for outcome in (path.with_name("other.json"), OSError("unavailable")):
            with patch.object(play, "windows_handle_path", side_effect=[outcome]):
                with self.assertRaises((ValueError, OSError)):
                    play.open_checked_file(path, windows=True)


if __name__ == "__main__":
    unittest.main()
