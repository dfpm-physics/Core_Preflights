#!/usr/bin/env python3
"""Offline tests for the Storage figures in content_snapshot.py. No database, no network: the connection and the HTTP
GET are fakes. Every path and byte here is invented.

  py -3.14 scripts/staging/test_content_figures.py
"""
import hashlib
import json
import sys
import tempfile
import unittest
import urllib.parse
import urllib.request
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import content_snapshot as cs  # noqa: E402

REF = "abcdefghijklmnopqrst"
PNG_A = b"\x89PNG fake figure A"
PNG_B = b"\x89PNG fake figure B, longer"


class FakeCursor:
    def __init__(self, db, name=None):
        self.db, self.name, self.itersize, self._one, self._all, self._rows = db, name, 1, None, [], []

    def execute(self, sql, params=None):
        self.db.sql.append(sql)
        if sql.startswith("SELECT count(*) FROM app."):
            self._one = (len(self.db.rows[sql.split("app.")[1]]),)
        elif sql.startswith("SELECT to_jsonb(m)::text FROM app."):
            self._rows = [(json.dumps(r),) for r in self.db.rows[sql.split("app.")[1].split()[0]]]
        elif "storage.objects" in sql:
            assert params == (cs.BUCKET,)
            self._all = [(p, None if s is None else str(s), t) for p, s, t in self.db.listing]

    def fetchone(self):
        return self._one

    def fetchall(self):
        return self._all

    def __iter__(self):
        return iter(self._rows)

    def close(self):
        pass


class FakeConn:
    def __init__(self, db):
        self.db = db

    def set_session(self, **kw):
        self.db.sessions.append(kw)

    def cursor(self, name=None):
        return FakeCursor(self.db, name)

    def rollback(self):
        pass

    def close(self):
        pass


class FakeDB:
    def __init__(self, listing, rows=None):
        self.listing, self.rows = listing, rows or {"courses": [{"id": 1, "code": "phys-000"}]}
        self.sql, self.sessions = [], []

    def connect(self):
        return FakeConn(self)


class FakeBucket:
    """GET by public URL. `objects` maps path -> bytes; anything else is a 404."""
    def __init__(self, objects):
        self.objects, self.calls = dict(objects), []

    def __call__(self, url):
        self.calls.append(url)
        base = cs.public_base(REF)
        assert url.startswith(base), url
        path = urllib.parse.unquote(url[len(base):])
        return (200, self.objects[path]) if path in self.objects else (404, b"")


def listing_for(objects, ctype="image/png"):
    return [(p, len(b), ctype) for p, b in sorted(objects.items())]


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def snap(self, objects, folder="nightly-20261207T000000Z", figures=True, listing=None):
        db = FakeDB(listing if listing is not None else listing_for(objects))
        bucket = FakeBucket(objects)
        m = cs.take(db.connect, REF, self.root / folder, "nightly", tables=["courses"], figures=figures, get=bucket)
        return m, db, bucket


class TakeTests(Base):
    def test_saves_every_object_with_its_hash_and_one_file_per_content(self):
        objs = {"q/one.png": PNG_A, "q/two words.png": PNG_B, "copy/one.png": PNG_A}
        m, db, bucket = self.snap(objs)
        f = m["figures"]
        self.assertEqual((f["bucket"], f["count_in_transaction"], f["lines_written"]), (cs.BUCKET, 3, 3))
        self.assertEqual(f["object_bytes"], 2 * len(PNG_A) + len(PNG_B))
        folder = self.root / "nightly-20261207T000000Z"
        lines = [json.loads(x) for x in (folder / cs.FIG_LIST).read_text(encoding="utf-8").splitlines()]
        self.assertEqual([x["path"] for x in lines], sorted(objs))
        for x in lines:
            self.assertEqual(x["sha256"], hashlib.sha256(objs[x["path"]]).hexdigest())
            self.assertEqual((x["size"], x["content_type"]), (len(objs[x["path"]]), "image/png"))
            self.assertEqual((folder / cs.FIG_DIR / f"{x['sha256']}.bin").read_bytes(), objs[x["path"]])
        self.assertEqual(len(list((folder / cs.FIG_DIR).iterdir())), 2)   # A is stored once
        self.assertIn("%20", "".join(bucket.calls))                     # the path is URL-quoted
        self.assertTrue(any("storage.objects" in s for s in db.sql))
        self.assertEqual(db.sessions[0].get("readonly"), True)
        saved = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["figures"], f)

    def test_an_empty_bucket_is_a_snapshot_of_zero_figures(self):
        m, _db, bucket = self.snap({})
        self.assertEqual(m["figures"]["count_in_transaction"], 0)
        self.assertEqual(bucket.calls, [])

    def test_no_figures_for_a_scratch_database(self):
        m, db, bucket = self.snap({"a.png": PNG_A}, figures=False)
        self.assertNotIn("figures", m)
        self.assertEqual(bucket.calls, [])
        self.assertFalse(any("storage.objects" in s for s in db.sql))
        self.assertFalse((self.root / "nightly-20261207T000000Z" / cs.FIG_DIR).exists())

    def test_an_unreadable_object_fails_and_writes_no_manifest(self):
        listing = listing_for({"a.png": PNG_A, "gone.png": PNG_B})
        with self.assertRaisesRegex(RuntimeError, "gone.png: HTTP 404"):
            self.snap({"a.png": PNG_A}, listing=listing)
        self.assertFalse((self.root / "nightly-20261207T000000Z" / "manifest.json").exists())

    def test_a_size_that_differs_from_the_list_fails(self):
        with self.assertRaisesRegex(RuntimeError, "bucket lists 999"):
            self.snap({"a.png": PNG_A}, listing=[("a.png", 999, "image/png")])

    def test_an_unknown_size_is_taken_from_the_bytes(self):
        m, _db, _b = self.snap({"a.png": PNG_A}, listing=[("a.png", None, None)])
        line = json.loads((self.root / "nightly-20261207T000000Z" / cs.FIG_LIST).read_text(encoding="utf-8"))
        self.assertEqual((line["size"], line["content_type"]), (len(PNG_A), None))
        self.assertEqual(m["figures"]["count_in_transaction"], 1)

    def test_a_path_that_is_not_plain_is_refused_before_any_request(self):
        for bad in ["../x.png", "/x.png", "a//b.png", "a\\b.png", "a/./b.png", "a\nb.png", ""]:
            bucket = FakeBucket({})
            with self.assertRaises(ValueError, msg=bad):
                cs.fetch_figure(REF, bad, bucket)
            self.assertEqual(bucket.calls, [], bad)

    def test_http_get_sends_only_a_get(self):
        seen = []

        class Resp:
            status = 200

            def read(self):
                return b"x"

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        def fake_urlopen(req, timeout=None):
            seen.append((req.get_method(), req.data, req.full_url))
            return Resp()
        with mock.patch.object(urllib.request, "urlopen", fake_urlopen):
            self.assertEqual(cs.http_get(cs.public_base(REF) + "a.png"), (200, b"x"))
        self.assertEqual(seen, [("GET", None, cs.public_base(REF) + "a.png")])


class CheckTests(Base):
    def setUp(self):
        super().setUp()
        self.objs = {"a.png": PNG_A, "b.png": PNG_B}
        self.m, _db, _b = self.snap(self.objs)
        self.folder = self.root / "nightly-20261207T000000Z"

    def run_check(self, live_objects, listing=None):
        db = FakeDB(listing if listing is not None else listing_for(live_objects))
        return cs.check(db.connect, self.folder, get=FakeBucket(live_objects))

    def test_an_unchanged_bucket_passes_with_no_note(self):
        _m, fails, warns = self.run_check(self.objs)
        self.assertEqual((fails, warns), ([], []))

    def test_a_figure_gone_from_the_bucket_fails(self):
        _m, fails, _w = self.run_check({"a.png": PNG_A})
        self.assertEqual(len(fails), 1)
        self.assertIn("b.png: GONE", fails[0])

    def test_listed_but_unreadable_fails(self):
        _m, fails, _w = self.run_check({"a.png": PNG_A}, listing=listing_for(self.objs))
        self.assertTrue(any("b.png: listed in the bucket but cannot be read" in f for f in fails), fails)

    def test_changed_bytes_and_an_added_object_are_notes(self):
        _m, fails, warns = self.run_check({"a.png": b"new bytes", "b.png": PNG_B, "c.png": PNG_A})
        self.assertEqual(fails, [])
        self.assertTrue(any("a.png: its bytes changed" in w for w in warns), warns)
        self.assertTrue(any("1 object(s) added" in w for w in warns), warns)

    def test_a_tampered_saved_file_fails(self):
        blob = self.folder / cs.FIG_DIR / f"{hashlib.sha256(PNG_A).hexdigest()}.bin"
        blob.write_bytes(b"tampered")
        _m, fails, _w = self.run_check(self.objs)
        self.assertTrue(any("a.png: the saved file does not match" in f for f in fails), fails)

    def test_a_missing_saved_file_fails(self):
        (self.folder / cs.FIG_DIR / f"{hashlib.sha256(PNG_B).hexdigest()}.bin").unlink()
        _m, fails, _w = self.run_check(self.objs)
        self.assertTrue(any("b.png: the saved file is missing" in f for f in fails), fails)

    def test_an_edited_list_fails(self):
        p = self.folder / cs.FIG_LIST
        p.write_text(p.read_text(encoding="utf-8").splitlines()[0] + "\n", encoding="utf-8")
        _m, fails, _w = self.run_check(self.objs)
        self.assertTrue(any("does not match the manifest" in f for f in fails), fails)

    def test_a_snapshot_without_figures_is_a_note_not_a_failure(self):
        m, _db, _b = self.snap({}, folder="nightly-20261207T000001Z", figures=False)
        fails, warns = cs.check_figures(m, self.root / "nightly-20261207T000001Z", [], FakeBucket({}))
        self.assertEqual(fails, [])
        self.assertIn("holds no figures", warns[0])


class NightlyTests(Base):
    def test_a_bucket_that_shrank_is_reported(self):
        prev = {"tables": {}, "figures": {"count_in_transaction": 5}}
        cur = {"tables": {}, "figures": {"count_in_transaction": 4}}
        self.assertEqual(cs.shrank(prev, cur), [(f"{cs.BUCKET} bucket", 5, 4)])
        self.assertEqual(cs.shrank(cur, prev), [])
        self.assertEqual(cs.shrank({"tables": {}}, cur), [])

    def test_prune_deletes_old_folders_with_figures_and_leaves_one_with_a_stray(self):
        names = ["nightly-20261201T000000Z", "nightly-20261202T000000Z", "nightly-20261203T000000Z"]
        for n in names:
            self.snap({"a.png": PNG_A}, folder=n)
        (self.root / names[1] / cs.FIG_DIR / "notes.txt").write_text("not ours", encoding="utf-8")
        out = []
        gone = cs.prune(self.root, 1, out.append)
        self.assertEqual(gone, [names[0]])
        self.assertTrue((self.root / names[1]).exists())
        self.assertTrue(any("left " + names[1] in x for x in out), out)

    def test_report_names_the_figures(self):
        m, _db, _b = self.snap({"a.png": PNG_A})
        out = []
        with mock.patch.object(cs.s1, "report"):
            cs.report(m, [], [], out.append)
        self.assertEqual(out, [f"figures  1 object(s) from {cs.BUCKET}, {len(PNG_A)} bytes"])


if __name__ == "__main__":
    unittest.main()
