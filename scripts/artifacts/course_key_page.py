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
  <script>(function(){try{var s=localStorage.getItem('cp.theme');var m=s||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');if(m==='dark')document.documentElement.setAttribute('data-theme','dark');}catch(e){}})();</script>
  <link rel="stylesheet" href="../../css/styles.css">
  <style>
    [hidden] { display: none !important; }
    .tutor-wrap { max-width: 780px; margin: 0 auto; padding: 18px 16px 40px; }
    .tutor-head h1 { font-size: 1.35em; margin: 0 0 2px; }
    .tutor-meta { color: var(--muted); font-size: 0.9em; }
    .tutor-card { border: 1px solid var(--border); border-radius: var(--radius, 10px); background: var(--card);
      padding: 16px; margin-top: 14px; }
    .tutor-status { margin-top: 12px; padding: 10px 12px; border-radius: 8px; border: 1px solid var(--border);
      font-size: 0.92em; line-height: 1.45; }
    .tutor-status.bad { border-color: #d1242f; color: #d1242f; }
    #chat { display: flex; flex-direction: column; gap: 12px; }
    .msg { border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; background: var(--card); }
    .msg-cadet { margin-left: 12%; }
    .msg-tutor { margin-right: 6%; }
    .msg-who { font-size: 0.78em; font-weight: 700; color: var(--muted); margin-bottom: 4px; text-transform: uppercase;
      letter-spacing: .04em; }
    .msg-body { line-height: 1.55; overflow-wrap: anywhere; }
    .msg-body p { margin: 0 0 .6em; } .msg-body p:last-child { margin-bottom: 0; }
    .msg-cadet .msg-body { white-space: pre-wrap; }
    .msg-thinking .msg-body { color: var(--muted); }
    #composer { margin-top: 14px; display: flex; flex-direction: column; gap: 8px; }
    #answer { width: 100%; min-height: 96px; resize: vertical; font: inherit; padding: 10px 12px;
      border: 1px solid var(--border); border-radius: 8px; background: var(--card); color: var(--text); }
    .row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
    .hint { color: var(--muted); font-size: 0.85em; }
    #report-body { line-height: 1.55; overflow-x: auto; }
    #report-body table { border-collapse: collapse; } #report-body td, #report-body th { border: 1px solid var(--border); padding: 4px 8px; }
  </style>
  <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/dist/umd/supabase.js" integrity="sha384-uteMfOloLDGt042uDz+xHGF3ym63/WQ6rFq7murQRG8Ih7QrXGEGNtWd8688sb4O" crossorigin="anonymous"></script>
  <script src="../../js/config.js"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/lz-string/1.5.0/lz-string.min.js" integrity="sha384-0d+Gr7vM4Drod8E3hXKgciWJSWbjD/opKLLygI9ktiWbuvlDwQLzU46wJ9s5gsp7" crossorigin="anonymous"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/marked/12.0.0/marked.min.js" integrity="sha384-NNQgBjjuhtXzPmmy4gurS5X7P4uTt1DThyevz4Ua0IVK5+kazYQI1W27JHjbbxQz" crossorigin="anonymous"></script>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.4.17/purify.min.js" integrity="sha512-2wT0W6vojz3cJuLoa/DxrPVQRinkfRjFWMWIDK4NghTqObEhpem1nEkeK0d9ZE+/hyvfMNuJZlfxM4LsRgeoSA==" crossorigin="anonymous"></script>
  <script type="application/json" id="lesson-data">__DATA__</script>
</head>
<body>
  <main class="tutor-wrap">
    <div class="tutor-head">
      <h1 id="lesson-title"></h1>
      <div class="tutor-meta" id="lesson-meta"></div>
    </div>

    <section class="tutor-card" id="start-panel">
      <p>This is a graded tutor conversation. The tutor asks you questions about the reading, one at a time. Answer
      in your own words. At the end it writes a short report, and you submit it to PREP.</p>
      <p class="hint">Your conversation is saved on the PREP server as you go. If you close this page, open the same
      link again and press Continue.</p>
      <div class="row">
        <button class="btn btn-primary" id="start-btn" disabled>Checking your sign-in&hellip;</button>
        <button class="btn" id="restart-btn" hidden>Start over (staff only)</button>
        <a id="signin-link" href="../../index.html" hidden>Open PREP and sign in</a>
      </div>
    </section>

    <div class="tutor-status" id="tutor-status" hidden></div>

    <section id="chat-panel" hidden>
      <div id="chat" aria-live="polite"></div>
      <div id="composer">
        <label for="answer" class="hint">Your answer</label>
        <textarea id="answer" maxlength="4000"></textarea>
        <div class="row">
          <button class="btn btn-primary" id="send-btn">Send</button>
          <span class="hint">Ctrl+Enter also sends.</span>
        </div>
      </div>
      <section class="tutor-card" id="report-panel" hidden>
        <h2>Your report</h2>
        <div id="report-body"></div>
        <div class="row" style="margin-top:12px">
          <button class="btn btn-primary" id="submit-btn" disabled>Submit to PREP</button>
          <button class="btn" id="retry-btn" hidden>Start a new try</button>
          <span class="hint" id="submit-note"></span>
        </div>
      </section>
    </section>
  </main>
  <script type="module" src="../../js/course-tutor.js"></script>
</body>
</html>
"""


def build(slug: str, course: str, title: str, course_label: str, lesson_label: str) -> bytes:
    if not SLUG_RE.match(slug):
        raise SystemExit(f"refusing slug {slug!r}: a lesson slug is <stem>-<8 lowercase hex> (contract section 3.2)")
    if not re.fullmatch(r"[a-z0-9-]{2,40}", course):
        raise SystemExit(f"refusing course {course!r}")
    data = json.dumps({"slug": slug, "course": course, "title": title, "course_label": course_label,
                       "lesson_label": lesson_label}, ensure_ascii=True)
    # A data block ends at the first "</": escape it so a title cannot close the script element.
    data = data.replace("</", "<\\/")
    page = PAGE.replace("__TITLE__", html_lib.escape(title)).replace("__DATA__", data)
    page = csp_pages.with_policy(page)
    problems = csp_pages.page_problems(page, f"gemini-course/{course}/{slug}.html")
    if problems:
        raise SystemExit("refusing: " + "; ".join(problems))
    return page.encode("utf-8")


def run(slug, course, title, course_label, lesson_label, commit):
    out = OUT_ROOT / course / f"{slug}.html"
    page = build(slug, course, title, course_label, lesson_label)
    same = out.exists() and out.read_bytes() == page
    state = "unchanged" if same else ("write" if commit else "WOULD WRITE")
    print(f"  course-key  {course}/{slug}.html  {len(page):,} B  {state}")
    if commit and not same:
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(page)
    if not commit:
        print("dry run - nothing written. Re-run with --commit.")
    return out
