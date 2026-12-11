"""The course-key transport of to_gemini.py: write site/gemini-course/<course>/<slug>.html.

    python scripts/artifacts/to_gemini.py --transport course-key --course phys-215 \
        --slug <slug> --title "Electric Charge and Coulomb's Law" --lesson-label "Lesson 2"          # dry run
    ... --commit                                                                                       # write

WHAT THIS TRANSPORT IS
    A course director has put ONE paid AI key on ONE course offering (migration 095). The tutor
    conversation runs on the server, in the gemini-course-proxy edge function, from a lesson bundle
    the tutor project builds. So this page carries no prompt, no model ladder and no key box -- the
    things the google-key builds port out of a published artifact. It is a small shell: the lesson's
    slug and title in a data block, and site/js/course-tutor.js, which sends the cadet's text with
    the cadet's own PREP sign-in and shows the tutor's reply.

    Graded mode only: there is no Study Mode on this page.

THE SHARED PAGE
    A lesson a director stores from the Assignments page (a version 2 lesson file) has no page of
    its own. They all use ONE page, site/gemini-course/lesson/tutor.html?slug=<tutor id>, which is
    this same shell with no slug in it. Write it again after any change to the template:

        python scripts/artifacts/course_key_page.py --shared            # dry run
        python scripts/artifacts/course_key_page.py --shared --commit

WHAT IS FROZEN, AND KEPT
    * The slug is the lesson's activities.slug, minted per offering (contract section 3.2): a
      readable stem, a hyphen, 8 lowercase hex. This script refuses any other shape and never
      invents one.
    * The report goes to site/student/interaction-submit.html with #t=interaction&i=&r=&d= exactly
      as every other build sends it, plus the additive transport marker v=gemini-course.

The page passes scripts/checks/csp_pages.py like every other shipped page (its policy is written here).
Standard library only. Dry-run by default; a page whose bytes already match is left alone.
"""
import html as html_lib
import json
import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
OUT_ROOT = REPO / "site" / "gemini-course"
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*-[0-9a-f]{8}$")

sys.path.insert(0, str(REPO / "scripts" / "checks"))
import csp_pages  # noqa: E402  (one policy builder for every page)

PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex, nofollow">
  <title>__TITLE__ &middot; PREP tutor</title>
  <link rel="stylesheet" href="../../css/course-tutor.css">
  <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js" integrity="sha384-uteMfOloLDGt042uDz+xHGF3ym63/WQ6rFq7murQRG8Ih7QrXGEGNtWd8688sb4O" crossorigin="anonymous"></script>
  <script src="../../js/config.js"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/lz-string/1.5.0/lz-string.min.js" integrity="sha384-0d+Gr7vM4Drod8E3hXKgciWJSWbjD/opKLLygI9ktiWbuvlDwQLzU46wJ9s5gsp7" crossorigin="anonymous"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.0/marked.min.js" integrity="sha384-NNQgBjjuhtXzPmmy4gurS5X7P4uTt1DThyevz4Ua0IVK5+kazYQI1W27JHjbbxQz" crossorigin="anonymous"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.4.17/purify.min.js" integrity="sha512-2wT0W6vojz3cJuLoa/DxrPVQRinkfRjFWMWIDK4NghTqObEhpem1nEkeK0d9ZE+/hyvfMNuJZlfxM4LsRgeoSA==" crossorigin="anonymous"></script>
  <script type="application/json" id="lesson-data">__DATA__</script>
</head>
<body>
  <!-- The iPREP tutor layout (THEME_REFERENCE.md section 3): header, start screen, messages, typing dots, error bar,
       composer, footer. The tutor itself runs on the PREP server; site/js/course-tutor.js drives this page. -->
  <div class="app">
    <div class="header">
      <div>
        <div class="eyebrow" id="eyebrow"></div>
        <div class="title" id="lesson-title"></div>
        <div class="subtitle" id="subtitle">A short Socratic conversation about today's topic.</div>
      </div>
      <div class="header-right" id="clock" hidden>
        <div class="timer" id="timer">0:00</div>
        <div class="timer-label" id="timer-label">elapsed</div>
      </div>
    </div>

    <div class="start" id="start-panel">
      <div class="start-card">
        <h2>Pre-Class Conversation</h2>
        <p>A short Socratic conversation about today's topic &mdash; about 10 minutes. Answer in your own words; the
        goal is your understanding, not a perfect performance. At the end, the tutor produces a report for you to
        submit to your instructor.</p>
        <div class="honor-box">This assignment is governed by the USAFA Honor Code. Do this on your own, in good
        faith. Do not have someone else's responses fed in, and do not paste from solution manuals.</div>
      </div>

      <div class="conn-row">
        <span class="conn-dot conn-checking" id="conn-dot"></span>
        <span class="conn-text" id="conn-text">Checking your sign-in&hellip;</span>
        <button class="conn-recheck" id="recheck-btn" disabled>Re-check</button>
      </div>
      <div class="conn-msg" id="conn-msg" hidden></div>

      <div class="start-card">
        <h2>Before you begin</h2>
        <p>Your conversation is saved on the PREP server as you go. If you close this page, open the same link again
        and press Continue.</p>
        <p class="who" id="who" hidden></p>
        <a class="signin-btn" id="signin-link" href="../../index.html" hidden>Open PREP and sign in &rarr;</a>
        <button class="start-btn" id="start-btn" disabled>Start Preflight &rarr;</button>
        <button class="study-btn" id="restart-btn" hidden>Start over (staff only)</button>
      </div>
    </div>

    <div class="messages" id="chat" aria-live="polite" hidden></div>
    <div class="error-bar" id="error-bar" hidden><span id="error-text"></span><button class="error-retry" id="error-retry" hidden>Retry</button></div>
    <div class="composer" id="composer" hidden>
      <textarea id="answer" rows="1" maxlength="4000" placeholder="Type your response&hellip;" aria-label="Your answer"></textarea>
      <button class="send-btn" id="send-btn" disabled>Send</button>
    </div>
    <div class="footer" id="footer" hidden>
      <span class="footer-note" id="footer-note">Enter to send &middot; Shift+Enter for new line</span>
      <span class="report-actions">
        <button class="retry-btn" id="retry-btn" hidden>Start a new try</button>
        <button class="submit-btn" id="submit-btn" hidden>Submit report &rarr;</button>
      </span>
    </div>
  </div>
  <script type="module" src="../../js/course-tutor.js"></script>
</body>
</html>
"""


def build(slug: str, course: str, title: str, course_label: str, lesson_label: str) -> bytes:
    if not SLUG_RE.match(slug):
        raise SystemExit(f"refusing slug {slug!r}: a lesson slug is <stem>-<8 lowercase hex> (contract section 3.2)")
    if not re.fullmatch(r"[a-z0-9-]{2,40}", course):
        raise SystemExit(f"refusing course {course!r}")
    return _page({"slug": slug, "course": course, "title": title, "course_label": course_label,
                  "lesson_label": lesson_label}, f"gemini-course/{course}/{slug}.html")


SHARED = "lesson/tutor.html"


def build_shared() -> bytes:
    """The one page for every lesson stored from the Assignments page. Its address names the lesson, so it holds none."""
    return _page({"slug": "", "title": "Preflight"}, f"gemini-course/{SHARED}")


def _page(lesson: dict, where: str) -> bytes:
    title = lesson["title"]
    data = json.dumps(lesson, ensure_ascii=True)
    # A data block ends at the first "</": escape it so a title cannot close the script element.
    data = data.replace("</", "<\\/")
    page = PAGE.replace("__TITLE__", html_lib.escape(title)).replace("__DATA__", data)
    page = csp_pages.with_policy(page)
    problems = csp_pages.page_problems(page, where)
    if problems:
        raise SystemExit("refusing: " + "; ".join(problems))
    return page.encode("utf-8")


def run(slug, course, title, course_label, lesson_label, commit):
    return _write(OUT_ROOT / course / f"{slug}.html", build(slug, course, title, course_label, lesson_label), commit)


def _write(out, page, commit):
    # Git may have checked the page out with CRLF line endings; that is the same page.
    same = out.exists() and out.read_bytes().replace(b"\r\n", b"\n") == page
    state = "unchanged" if same else ("write" if commit else "WOULD WRITE")
    print(f"  course-key  {out.parent.name}/{out.name}  {len(page):,} B  {state}")
    if commit and not same:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(page)
    if not commit:
        print("dry run - nothing written. Re-run with --commit.")
    return out


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser(description="Write the shared course-key tutor page.")
    ap.add_argument("--shared", action="store_true", required=True)
    ap.add_argument("--commit", action="store_true")
    a = ap.parse_args()
    _write(OUT_ROOT / SHARED, build_shared(), a.commit)
