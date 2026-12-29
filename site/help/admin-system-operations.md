> **Starter stub.** The operational detail lives in `docs/operations/SYSTEM_GUIDE.md`; this page is
> the orientation layer over it. Expand as procedures settle.

## Start of semester

**Check that Supabase is running first.** The production project is on a paid tier, which does
not pause for inactivity. If the site looks broken, still look at the project in the Supabase
dashboard before anything else: a stopped or paused database looks exactly like a broken site. The
staging project is not on a recorded tier, and a free-tier project pauses after roughly a week
idle; unpause it from the dashboard. The production project keeps daily backups, which do not include
files in Storage, so the lesson figures and the stored artifact sources are not covered by them.

Then, in order: **roster import** and **section→instructor assignment**. **Student account
provisioning runs by itself** as of 2026-07-27 — the import creates a login for every new cadet and
reports how many. The **Provision accounts** button is still there and still matters: it is how you
finish the job after supplying an address for anyone the import had to skip (below). It
bulk-creates auth accounts for everyone in the course who lacks one, runs serially, and reports
per-student failures rather than aborting.

**Sections are normally created by the import**, from the section codes the roster file references,
which is why the import comes first. On a first import into a brand-new course that is *every*
section in the file: the preview lists them and offers **Create these sections and re-check** in one
click, then imports the rows against them.

For a section that appears later, **Admin → Staff → Section coverage → + Add section** creates one
at a time. There is still no rename or retire control.

*(Corrected 2026-07-28. This said sections could not be created on their own and that the import was
the only route — while the import, on an offering with no sections at all, skipped its own
unknown-section check and then refused to commit. A new course could not be populated by either
path. Both work now.)*

A section made this way also gets its **meeting days** filled in from its code, so its deadlines are
correct straight away — `M1A` is an M-day section, `T3B` a T-day one. A day letter counts only when a
digit follows it, so a code such as `LAB-3` gets no meeting day, which is right for a course that does
not use M and T days. It is a starting value stored on the section, not a rule applied on every read,
so a code that does not begin with the day it meets needs correcting once; left wrong, that section
falls back to each assignment's default deadline rather than its own day's.

Each course also keeps its own list of meeting days, M and T unless changed. Whoever makes the course
sets it under **More options** on **Courses and terms**. **Add a section** offers only
the days on that list, and a roster preview adds a line when a new section's day is not on it. The
list guides what is offered; it never changes a section that already holds another day.

**Provisioning depends on the roster carrying real email addresses.** A cadet's login is the
address on their roster row, taken from the registrar's export; anyone imported without one is
skipped rather than given a fabricated address, and the count is reported back. New accounts start
on the last six digits of the cadet ID and are forced to change it at first sign-in.

**Who can make a course** (2026-12-04): any faculty member. **Courses and terms → Set up a course
for a term** makes a new course, or a new term of a course that already exists (so somebody can take
a course over when its director leaves), and makes the person who sets it up its director. A new term
of an existing course is only for somebody who already teaches or directs some term of it, because a
director edits the course's shared assignments and questions, which every term uses; anybody else asks
a site administrator. That
director can make it active from its checklist, once no other term of the same course is active.
Only a site administrator makes a **term**, makes somebody **else** the director of a new course, or
deletes a course for a term.

**A term holds its M-days and T-days** (2026-12-07). Which dates are M-days and which are T-days
comes from the academy calendar, copied into the site as a file. When a site administrator makes a
new term, **From the academy calendar** fills its code, name and dates from that file, and the term
stores its M-days and T-days. For a term that already exists, use **M-days and T-days of each term**
on **Courses and terms**: choose the calendar term and select **Load days**. Every course in the term
then reads those days, and the Assignments page uses them to fill due dates. Loading days changes no
assignment. This needs a database update (migration 092); until it is applied the form still fills
from the calendar, but no days are stored and the load section is not shown.

**Staff accounts work the same way** (2026-07-27): a new instructor is created on a derived default
— the last word of their name plus `1234` — is forced to replace it before PREP will do anything, and can be
put back on it by a course director from **Admin → Staff**. **Only a site administrator creates a
staff login** (2026-12-04); a director adds people who already have one. Nobody types or is shown a password at
any point, for either role. There is no password reset by email anywhere in PREP — see
[Student accounts and passwords](help.html?doc=accounts).

## The System page (browse and edit any table)

**System** in the menu is for system administrators. It opens every table in the database, the way
an admin site for a web framework does. Changes there are live at once.

- **Home.** The tables are in groups (People, Courses and terms, and so on), each with its row count.
  "no access" means a browser may not read that table; only the server can. **Find** looks up a cadet
  ID, a name, an email, a course or section code, or an assignment slug. **Your recent changes**
  lists the rows you changed from this browser. It keeps no names, but it does keep each row's key
  (a cadet ID, for a cadet) in this browser until you press **Clear**. Press it on a shared computer.
- **A table.** Search looks in the text columns. A whole number, such as a cadet ID, or a pasted id
  also matches exactly. Use **Filter** on the right to narrow the list. The address keeps the page,
  the sort and the filters (ids, codes and yes/no values), so Back and bookmarks work. It never keeps
  the search text. Click the
  first cell of a row to open it. Click a linked value (a section, a course) to open that row.
  **Columns…** chooses what the list shows. **Export CSV** downloads every matching row, up to 5,000,
  with a readable label beside each link; the page tells you when it stops at the limit. Tick rows on
  the page to export or delete only those (a tick does not carry to the next page).
- **A row.** The fields are in boxes, and each one shows the column's own description. A changed
  field turns gold. **Save** first shows each change as "before → after". Only the changed fields
  are sent, so an untouched value is never rewritten, and a row's key can never be changed here.
  **Related rows** counts the rows in other tables that link to this one, and says which ones a
  delete would remove with it.
- **Delete** first counts everything the database would remove or clear with the row. It says so
  when it could not count a linked table. Then it asks you to type a confirmation: the row's name or
  key, or "delete 12" when 12 rows in all would go. There is no undo.

The page grants nothing. Every read and write runs as you, so the database's own rules decide what
you may change. A few tables are read-only by design, and the page says why above the list.

## The department AI key

The department can pay for a course's AI tutor with one key. Open the menu under your name and select **Department AI key**.

1. Paste the key and select **Save key**. PREP stores it encrypted, shows only its last 4 characters, and nobody can read it back.
2. Set the limit for all classes together, per month.
3. Find the class and select **Allow**. Change its limits if you need to, then select **Save limits**.

Allowing a class changes nothing by itself. Its director then sees a choice on **Admin → AI key**: the department key, or the
course's own. A course you have not allowed sees only the box for its own key.

**Take off the list** puts a class back on its own key, if it has one. If it has none, its tutor stops; the page tells you
before you confirm. **Remove key** stops the tutor of every class that uses the department key until you set a new one. The
spending shown is an estimate; the Google billing page is the record.

## Deploys

The site is static, served by GitHub Pages from `main`. **Pushing to `main` changes the production
site** after a one-to-two minute rebuild. Editing a file locally changes nothing until it is
committed *and* pushed. There is no build step, and the site itself has no Node dependency — do not
add one. (Optional developer tooling may use Node locally; nothing on the deploy path may need it.)

## Migrations

**There are two chains, numbered independently, and they must not be interleaved.**
`supabase/migrations/*.sql` is the chain for the original schema; `supabase/migrations/app/*.sql` is
the chain for the PREP v2 schema. A `014` in one has nothing to do with a `014` in the other.

**Adding a migration file is not applying it.** Applying one is coordinated in advance — never two
at once, and never while another operator is mid-run — and recorded in `CHANGELOG.md`.

Applying anything in the v2 chain is *designed* to need one extra step: the role that owns that
schema is meant to sit unable to log in, so a schema change starts with a person re-enabling it and
ends with them sealing it again — intentional friction, not an obstacle to route around.

**That seal is currently open** and has been since 2026-07-23, because the v2 model has been under
continuous revision and re-sealing between every change was not practical (confirmed against the
database on 2026-08-07). So the friction is not there right now. **The coordination rule is
unchanged and does not depend on it:** a schema change is still agreed in advance, applied by one
person, never run by two operators at once, and recorded in `CHANGELOG.md`. An open seal is not
permission — it just means nothing will stop you, which is the reason to be more careful rather
than less.

## Frozen contracts

Two URLs may not move: the endpoint an interactive lesson posts its report to, and the authoring
page that AI-generated prefill links target. Both were forwarding stubs until the site redesign was
promoted onto the public URLs on 2026-07-28; each is now the real page, at the identical address,
which is what the stubs existed to guarantee. Changing either means rebuilding every deployed lesson
artifact by hand — a between-semesters operation, never mid-term.

Multi-term work must be additive: new columns, not changed wire formats.

## Secrets

The service key bypasses row-level security. It belongs in a gitignored local config file and
nowhere else — not in a committed file, not in a URL or query string, not in the changelog. The
anon key in the site config is public on purpose and protected by RLS.

## The changelog is not a lock

It is an audit trail. Before mutating live data or pushing to `main`: designate one operator,
confirm nobody else is mid-run, fetch and confirm your branch has not diverged, and never
force-push. Two agents must never share one working tree.

## Reference

- `docs/operations/SYSTEM_GUIDE.md` — the operating guide
- `.ai/instructions/CORE.md` — the operating contract, authoritative
- `.ai/instructions/PROJECT.md` — architecture, roles, and the full data model
