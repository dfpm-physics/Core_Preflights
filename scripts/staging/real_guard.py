"""The guard every STAGING writer runs: it refuses to change a row of a real class.

WHY   Staging was built to be thrown away, and its tools assume it holds only invented rows. Since 2026-12-04
instructors build real classes there for the next term (docs/operations/V2-PAID-PROJECT-CUTOVER.md, Phase 0). A
re-run seed, a gate builder or a clean-up must not touch those classes.

WHAT IS REAL   real_terms.json, beside this file, lists term codes. It is the only list: nothing is real unless its
term is on it. A missing or unreadable file is a refusal, never "nothing is real". From the listed terms, "real"
spreads over the database by its own foreign keys, to a fixed point:
  * a term on the list;
  * a course with any offering under a real term, and EVERY row of that course (its other offerings included);
  * every row that points at a real row through a foreign key inside schema app (offerings, sections,
    assignments, activities, questions, keys, due dates, enrollments, grades and so on);
  * an assignment or activity that a real offering uses, even when it belongs to no real course;
  * every staff account, and every student, whose email is not on the made-up domain the seeds use
    (@prep-staging.example), with that account's auth.users row. A NULL email counts as real.

HOW IT CHECKS   Guard(cur) reads an md5 of every real row, in the writer's own transaction, before it writes. Guard.check()
reads them again after the writer has run and before it commits. Any real row added, changed or removed is a refusal
that names each table and its count, and the writer rolls back. The comparison is of whole rows, so it does not depend on
how the writer wrote (ON CONFLICT, a trigger, a cascade, a savepoint): only on what changed.
  A person editing a real class on the site during the run can also show as a change. That refusal is safe: run again.

TWO MORE REFUSALS, before any write
  * refuse_codes(): the writer names the course and term codes it builds. A code that is a real course or a real term
    is refused at once, with the count of real rows under it.
  * require_beside_real(): while the database holds any real row, a seed that recreates made-up people and their
    guessable logins (the site's own default password rule; the seed headers are public) needs --beside-real. The
    seeded global admin can read every real class. Ask the course director first.

Standard library only. psycopg2 is used through the cursor the caller passes in.
"""
import json
import re
from pathlib import Path

MARKER = Path(__file__).resolve().with_name("real_terms.json")
TEST_EMAIL_DOMAIN = "prep-staging.example"
_TERM_CODE = re.compile(r"[a-z0-9][a-z0-9-]{0,40}")

# Child -> parent rules that are not foreign-key direction: a real child makes its parent real.
REVERSE = [
    ("course_offerings", "course_id", "courses", "id"),
    ("assignment_offerings", "assignment_id", "assignments", "id"),
    ("offering_activities", "activity_id", "activities", "id"),
]
# The auth.users columns that matter for an account. Sign-in times are left out: a person signing in is not a change.
AUTH_COLS = ["id", "email", "encrypted_password", "raw_app_meta_data", "banned_until", "deleted_at"]


class Refused(Exception):
    """Raised when the guard refuses. The text starts with REFUSED."""

    def __init__(self, msg):
        super().__init__(msg if msg.startswith("REFUSED") else f"REFUSED  {msg}")


def load_real_terms(path=None):
    """The listed term codes, as a sorted tuple. Fails closed: a missing or malformed file is a refusal."""
    p = Path(path) if path else MARKER
    if not p.is_file():
        raise Refused(f"the real-terms marker {p.name} is missing. Without it nothing can be told apart, so nothing is written.")
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise Refused(f"the real-terms marker {p.name} is not readable JSON ({type(exc).__name__}).")
    terms = data.get("real_terms") if isinstance(data, dict) else None
    if not isinstance(terms, list) or not all(isinstance(t, str) and _TERM_CODE.fullmatch(t) for t in terms):
        raise Refused(f"the real-terms marker {p.name} has no list 'real_terms' of lower-case term codes.")
    if len(set(terms)) != len(terms):
        raise Refused(f"the real-terms marker {p.name} lists a term twice.")
    return tuple(sorted(terms))


def _is_test_email(email):
    return isinstance(email, str) and email.lower().endswith("@" + TEST_EMAIL_DOMAIN)


class Scope:
    """Every app table's rows, with enough columns to follow foreign keys, and the set of real rows."""

    def __init__(self, cur, terms):
        self.terms = terms
        self.fks = self._fks(cur)
        self.tables = self._tables(cur)
        needed = {t: set(pk) for t, pk in self.tables.items()}
        for child, ccols, parent, pcols in self.fks:
            needed[child].update(ccols)
            needed[parent].update(pcols)
        for child, ccol, parent, pcol in REVERSE:
            needed.setdefault(child, set()).add(ccol)
            needed.setdefault(parent, set()).add(pcol)
        needed["terms"].add("code")
        needed["courses"].add("code")
        needed["instructors"].add("id")
        needed["students"].add("email")
        self.rows = {}  # table -> list of (key, md5, {col: text})
        for t in sorted(self.tables):
            cols = sorted(needed[t])
            sel = ", ".join(f'"{c}"::text' for c in cols)
            cur.execute(f'SELECT md5(to_jsonb(r)::text){", " + sel if sel else ""} FROM app."{t}" r')  # noqa: S608
            out, seen = [], {}
            for rec in cur.fetchall():
                vals = dict(zip(cols, rec[1:]))
                pk = self.tables[t]
                if pk:
                    key = tuple(vals[c] for c in pk)
                else:  # no primary key: the row's own hash, numbered when two rows are equal
                    n = seen[rec[0]] = seen.get(rec[0], 0) + 1
                    key = ("row", rec[0], n)
                out.append((key, rec[0], vals))
            self.rows[t] = out
        self.auth = {}
        cur.execute("""SELECT column_name::text FROM information_schema.columns
                        WHERE table_schema = 'auth' AND table_name = 'users'""")
        have = {r[0] for r in cur.fetchall()}
        if "id" in have:
            cols = [c for c in AUTH_COLS if c in have]
            email = "lower(email::text)" if "email" in have else "NULL::text"
            cur.execute(f"SELECT id::text, {email}, md5(jsonb_build_array({', '.join(cols)})::text) "  # noqa: S608
                        "FROM auth.users")
            self.auth = {r[0]: (r[1], r[2]) for r in cur.fetchall()}
        else:
            # Not visible. Safe only when this role cannot change auth.users either; otherwise fail closed.
            cur.execute("""SELECT to_regclass('auth.users') IS NOT NULL AND (
                                  has_table_privilege('auth.users', 'INSERT') OR has_table_privilege('auth.users', 'UPDATE')
                               OR has_table_privilege('auth.users', 'DELETE'))""")
            if cur.fetchone()[0]:
                raise Refused("this role can change auth.users but cannot read it, so real accounts cannot be checked.")
        self.real = self._spread()

    @staticmethod
    def _fks(cur):
        cur.execute("""SELECT ch.relname::text, pa.relname::text,
                              ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, o)
                                      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.o),
                              ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, o)
                                      JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.o)
                         FROM pg_constraint c
                         JOIN pg_class ch ON ch.oid = c.conrelid
                         JOIN pg_class pa ON pa.oid = c.confrelid
                        WHERE c.contype = 'f' AND ch.relnamespace = 'app'::regnamespace
                          AND pa.relnamespace = 'app'::regnamespace""")
        return [(ch, list(cc), pa, list(pc)) for ch, pa, cc, pc in cur.fetchall()]

    @staticmethod
    def _tables(cur):
        cur.execute("""SELECT c.relname::text,
                              ARRAY(SELECT a.attname::text FROM pg_index i
                                      JOIN unnest(i.indkey::int2[]) WITH ORDINALITY k(n, o) ON true
                                      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.n
                                     WHERE i.indrelid = c.oid AND i.indisprimary ORDER BY k.o)
                         FROM pg_class c WHERE c.relnamespace = 'app'::regnamespace AND c.relkind IN ('r', 'p')""")
        return {t: list(pk) for t, pk in cur.fetchall()}

    def _seeds(self):
        real = {t: set() for t in self.tables}
        for i, (_k, _h, v) in enumerate(self.rows.get("terms", [])):
            if v.get("code") in self.terms:
                real["terms"].add(i)
        for i, (_k, _h, v) in enumerate(self.rows.get("instructors", [])):
            email = self.auth.get(v.get("id"), (None, None))[0]
            if not _is_test_email(email):
                real["instructors"].add(i)
        for i, (_k, _h, v) in enumerate(self.rows.get("students", [])):
            if not _is_test_email(v.get("email")):
                real["students"].add(i)
        return real

    def _spread(self, real=None):
        real = real if real is not None else self._seeds()
        rules = [(c, cc, p, pc) for c, cc, p, pc in self.fks if c in self.rows and p in self.rows]
        rules += [(p, [pc], c, [cc]) for c, cc, p, pc in REVERSE if c in self.rows and p in self.rows]
        changed = True
        while changed:
            changed = False
            for child, ccols, parent, pcols in rules:
                if not real[parent]:
                    continue
                keys = {tuple(self.rows[parent][i][2].get(c) for c in pcols) for i in real[parent]}
                for i, (_k, _h, v) in enumerate(self.rows[child]):
                    if i in real[child]:
                        continue
                    tup = tuple(v.get(c) for c in ccols)
                    if None not in tup and tup in keys:
                        real[child].add(i)
                        changed = True
        return real

    def fingerprint(self):
        """{table: {key: md5}} of the real rows, plus the auth.users rows of real staff and students."""
        fp = {t: {self.rows[t][i][0]: self.rows[t][i][1] for i in idx} for t, idx in self.real.items() if idx}
        ids = {self.rows["instructors"][i][2]["id"] for i in self.real.get("instructors", ())}
        auth = {k: v[1] for k, v in self.auth.items() if k in ids or not _is_test_email(v[0])}
        if auth:
            fp["auth.users"] = {(k,): h for k, h in auth.items()}
        return fp

    def under(self, table, col, values):
        """How many real rows sit under the rows of `table` whose `col` is in `values` (the rows themselves included)."""
        seed = {t: set() for t in self.tables}
        for i, (_k, _h, v) in enumerate(self.rows.get(table, [])):
            if v.get(col) in values and i in self.real.get(table, ()):
                seed[table].add(i)
        if not seed[table]:
            return 0
        spread = self._spread(seed)
        return sum(len(spread[t] & self.real[t]) for t in spread)


def diff(before, after):
    """Pure. {table: (added, changed, removed)} for every table where a real row moved."""
    out = {}
    for t in sorted(set(before) | set(after)):
        b, a = before.get(t, {}), after.get(t, {})
        added = sum(1 for k in a if k not in b)
        removed = sum(1 for k in b if k not in a)
        changed = sum(1 for k in a if k in b and a[k] != b[k])
        if added or removed or changed:
            out[t] = (added, changed, removed)
    return out


class Guard:
    """Create it in the writer's transaction BEFORE the first write; call check() before committing."""

    def __init__(self, cur, marker=None, out=print):
        self.cur, self.out = cur, out
        self.terms = load_real_terms(marker)
        self.scope = Scope(cur, self.terms)
        self.before = self.scope.fingerprint()
        n = sum(len(v) for t, v in self.before.items() if t != "auth.users")
        self.real_rows = n
        out(f"guard    real terms {', '.join(self.terms) or '(none listed)'}: {n} real row(s) in schema app, "
            f"{len(self.before.get('auth.users', {}))} real account(s), protected")

    def require_beside_real(self, beside_real):
        if self.real_rows and not beside_real:
            raise Refused(f"this database holds {self.real_rows} real row(s) of a real class. This seed recreates made-up "
                          "people whose logins follow the public default-password rule, and they could read or change real "
                          "work. Ask the course director, then pass --beside-real. Nothing was written.")

    def refuse_codes(self, course_codes=(), term_codes=()):
        hits = []
        for code in course_codes:
            n = self.scope.under("courses", "code", {code})
            if n:
                hits.append(f"course {code} ({n} real row(s) under it)")
        for code in term_codes:
            if code in self.terms:
                n = self.scope.under("terms", "code", {code})
                hits.append(f"term {code} (listed as real; {n} real row(s) under it)")
        if hits:
            raise Refused("this writer builds under a real class: " + "; ".join(hits) + ". Nothing was written.")

    def check(self):
        """Re-read the real rows in the same transaction. Raises Refused when any moved."""
        after = Scope(self.cur, self.terms).fingerprint()
        self.after = after
        moved = diff(self.before, after)
        if moved:
            lines = [f"{t}: {a} added, {c} changed, {r} removed" for t, (a, c, r) in moved.items()]
            total = sum(a + c + r for a, c, r in moved.values())
            raise Refused(f"this run would have touched {total} real row(s), so it is rolled back. " + "; ".join(lines))
        self.out(f"guard    checked: no real row was added, changed or removed")


def guarded(conn, work, *, commit, beside_real=False, course_codes=(), term_codes=(), marker=None, out=print):
    """Run work(cur) in one transaction on conn under the guard. Commit only when commit is True and the guard passes.

    Returns 0 on success, 1 on a refusal or an error. Always leaves the connection rolled back or committed.
    """
    if conn.autocommit:
        out("REFUSED  a writing autocommit session cannot be guarded; nothing was run.")
        return 1
    cur = conn.cursor()
    try:
        guard = Guard(cur, marker, out)
        guard.require_beside_real(beside_real)
        guard.refuse_codes(course_codes, term_codes)
        work(cur)
        if conn.autocommit:
            raise Refused("the work switched the session to autocommit, so its writes could not be guarded.")
        guard.check()
        if commit:
            conn.commit()
            out("committed.")
        else:
            conn.rollback()
            out("rolled back. Nothing written.")
        return 0
    except Refused as exc:
        conn.rollback()
        out(str(exc))
        return 1
    except Exception as exc:  # noqa: BLE001
        conn.rollback()
        out(f"FAILED, rolled back. {type(exc).__name__}: {(str(exc).strip().splitlines() or [''])[0]}")
        return 1


def _guarded_connection_class():
    """Built on first use, so importing this module never needs psycopg2."""
    import psycopg2.extensions as ext

    class GuardedConnection(ext.connection):
        """A psycopg2 connection whose commit() refuses when a real row moved. Pass it as connection_factory.

        The baseline is read at the first cursor() call (after the caller's set_session), in its own transaction that is
        then rolled back. Every commit() first re-reads the real rows in the caller's transaction; a moved row raises
        Refused and the transaction is rolled back. After a good commit, what was committed becomes the new baseline. A
        read-only session is not guarded (it cannot write). An autocommit session that can write is refused, because
        each statement would commit before the guard could look.
        """
        _guard = None
        _guard_quiet = False

        def cursor(self, *a, **kw):
            if self.autocommit and not self.readonly:
                raise Refused("a writing autocommit session cannot be guarded; nothing was run.")
            if self._guard is None and not self.readonly and self.status == ext.STATUS_READY:
                cur = super().cursor()
                self._guard = Guard(cur, out=(lambda *_: None) if self._guard_quiet else print)
                super().rollback()
            return super().cursor(*a, **kw)

        def commit(self):
            if self.autocommit and not self.readonly:
                raise Refused("a writing autocommit session cannot be guarded; its statements were not checked.")
            if self.readonly:
                return super().commit()
            if self._guard is None:
                super().rollback()
                raise Refused("the guard had no baseline before this commit, so it was rolled back.")
            self._guard.cur = super().cursor()
            try:
                self._guard.check()
            except Refused:
                super().rollback()
                raise
            super().commit()
            self._guard.before = self._guard.after

        def __exit__(self, exc_type, exc, tb):
            if exc_type is None:
                self.commit()
            else:
                self.rollback()
            return False

    return GuardedConnection


_CLASS = None


def connection_class():
    """The guarded psycopg2 connection class, for a writer that builds its own psycopg2.connect() call."""
    global _CLASS
    if _CLASS is None:
        _CLASS = _guarded_connection_class()
    return _CLASS


def connect(url, **kw):
    """psycopg2.connect(url, **kw) with the guard on every commit. Use it for any writer on the staging database."""
    import psycopg2
    return psycopg2.connect(url, connection_factory=connection_class(), **kw)
