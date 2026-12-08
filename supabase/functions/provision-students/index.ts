import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// provision-students — bulk-create Supabase Auth accounts for enrolled students.
//
// MOVED TO SCHEMA `app` (PREP v2). What changed, and why each change was forced:
//   course_id 'phys-215'      -> course_offering_id (uuid). Provisioning is a per-TERM action:
//                                staff_assignments and enrollments both attach people to an
//                                offering, so "the students of Physics 215" is only answerable
//                                for a given semester.
//   instructor_course_access  -> staff_assignments (role='director' on that offering)
//   students.section_id       -> enrollments (a student may hold several)
//
// The admin client is pinned to schema `app`; `public` is no longer touched by this function.
//
// ── 2026-07-21: THE SIGN-IN ADDRESS IS NO LONGER INVENTED ────────────────────────────────────
// This function used to mint `<cadetId>@usafa.edu` because the roster CSV carried no address.
// That string was never a real mailbox, which is why every password-recovery path built on top
// of it silently recovered nobody. The registrar export carries a real `Email` column, migration
// 008 stores it, and provisioning now uses it.
//
// A cadet with no stored address is SKIPPED rather than given a fabricated one. Refusing is the
// point: falling back would recreate the unreachable-mailbox problem one account at a time, and
// the fix — re-import the roster — is something the operator can actually do. The error names
// them so it is actionable.
//
// The password convention is unchanged (last 6 digits of the cadet ID), but new accounts are now
// FLAGGED `must_change_password`, so that shared-knowledge default survives exactly one sign-in.
// The flag lives in `app_metadata`, which is service-role-only — in `user_metadata` the student
// could clear it from a browser console and keep the default forever.

// ── 2026-12-07: AN ADDRESS THAT ALREADY HAS A LOGIN IS LINKED, NOT REPORTED AS A FAILURE ────────
// A second run started while the first was still making logins (the page showed the old count and a
// Provision button), and every createUser for a login the first run had just made failed with "already
// registered". The page could only say "N failed - see the browser console" (director's feedback).
// Now, when the address already has a login, that login is linked to this cadet if it is safe:
// it is not a staff login, and it is not linked to another cadet. Its password is never changed.
// Otherwise the cadet is reported with the reason. Each failure is also returned as
// { student_id, reason } in `failures`, which the page lists; no failure text carries a name.

const ALREADY_REGISTERED = /already (been )?registered|already exists/i;

// Every login's address, read once per run and only when the first "already registered" answer comes back. The
// admin API has no lookup by address, so the list is paged; reading it once keeps a run with many such cadets
// inside the function's time limit.
// deno-lint-ignore no-explicit-any
async function loginsByEmail(admin: any): Promise<Map<string, string> | "error"> {
  const map = new Map<string, string>();
  for (let page = 1; page <= 200; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) return "error";
    const users = (data?.users ?? []) as { id: string; email?: string }[];
    for (const u of users) if (u.email) map.set(u.email.toLowerCase(), u.id);
    // Stop on an empty page or when the API says there is no next one; never trust the page size.
    if (!users.length || (data && "nextPage" in data && !data.nextPage)) break;
  }
  return map;
}

// deno-lint-ignore no-explicit-any
async function linkExistingLogin(admin: any, logins: Map<string, string> | "error", studentId: number, email: string): Promise<string | null> {
  if (logins === "error") return "this email address already has a login, and the login list could not be read to link it";
  const loginId = logins.get(email.toLowerCase());
  if (!loginId) return "this email address already has a login, but it could not be found to link it";

  const { data: staff, error: staffErr } = await admin.from("instructors").select("id").eq("id", loginId).maybeSingle();
  if (staffErr) return "could not check whether that login is a staff login: " + staffErr.message;
  if (staff) return "this email address belongs to a staff login, so it was not linked to the cadet";

  const { data: holders, error: holdErr } = await admin.from("students").select("student_id").eq("auth_user_id", loginId);
  if (holdErr) return "could not check who that login belongs to: " + holdErr.message;
  const other = (holders ?? []).find((h: { student_id: number }) => Number(h.student_id) !== studentId);
  if (other) return "the login for this email address is already linked to another cadet";
  if ((holders ?? []).length) return null;      // another run linked it to this cadet already

  // Only a cadet who still has no login. Both columns are UNIQUE, so the database refuses a second link.
  const { data: done, error: linkErr } = await admin.from("students")
    .update({ auth_user_id: loginId }).eq("student_id", studentId).is("auth_user_id", null).select("student_id");
  if (linkErr) return "could not link the existing login: " + linkErr.message;
  if (!(done ?? []).length) return "this cadet was given a different login while this run was working";
  return null;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function ok(body: object) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const body = await req.json();
    const courseOfferingId = body.course_offering_id;

    if (!courseOfferingId) {
      // Name the migration explicitly rather than failing as "missing field": a caller still
      // sending course_id is running pre-v2 code, and that is the useful thing to say.
      return ok({
        error: body.course_id
          ? "course_id is no longer accepted — provisioning is per term. Send course_offering_id."
          : "course_offering_id is required",
      });
    }

    const supabaseAdmin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { db: { schema: "app" } }
    );

    // Verify caller is authenticated
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return ok({ error: "Not authenticated" });

    const supabaseClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } }, db: { schema: "app" } }
    );

    const { data: { user: caller }, error: authErr } = await supabaseClient.auth.getUser();
    if (authErr || !caller) return ok({ error: "Not authenticated: " + (authErr?.message ?? "no user") });

    // Authorized = global admin, or a director OF THIS OFFERING.
    const { data: callerInstructor, error: instrErr } = await supabaseAdmin
      .from("instructors")
      .select("is_global_admin")
      .eq("id", caller.id)
      .maybeSingle();

    if (instrErr) return ok({ error: "Could not verify caller: " + instrErr.message });
    if (!callerInstructor) return ok({ error: "Caller is not an instructor" });

    const { data: callerStaff } = await supabaseAdmin
      .from("staff_assignments")
      .select("role")
      .eq("instructor_id", caller.id)
      .eq("course_offering_id", courseOfferingId)
      .eq("role", "director");

    const isGlobalAdmin = callerInstructor.is_global_admin === true;
    const isCourseDirector = (callerStaff || []).length > 0;

    if (!isGlobalAdmin && !isCourseDirector) {
      return ok({ error: "Only course directors or system admins can provision student accounts" });
    }

    // Students enrolled in this offering who have no auth account yet.
    const { data: sections, error: sectErr } = await supabaseAdmin
      .from("sections")
      .select("id")
      .eq("course_offering_id", courseOfferingId);

    if (sectErr) return ok({ error: "Could not fetch sections: " + sectErr.message });

    const sectionIds = (sections || []).map((s: { id: string }) => s.id);
    if (!sectionIds.length) return ok({ success: true, count: 0, errors: [] });

    // Reach the person through the enrollment. `students` no longer carries a section, and a
    // person may be enrolled in another course this function has no business provisioning.
    const { data: enrollments, error: enrErr } = await supabaseAdmin
      .from("enrollments")
      .select("student_id, students!inner(student_id, name, email, auth_user_id)")
      .in("section_id", sectionIds)
      .eq("status", "active")
      .is("students.auth_user_id", null);

    if (enrErr) return ok({ error: "Could not fetch students: " + enrErr.message });
    if (!enrollments?.length) return ok({ success: true, count: 0, errors: [] });

    // One person may hold several enrollments in the same offering; provision them once.
    type Row = { student_id: number; students: { name: string; email: string | null } };
    const byId = new Map<number, { name: string; email: string | null }>();
    for (const e of enrollments as unknown as Row[]) {
      if (!byId.has(e.student_id)) {
        byId.set(e.student_id, { name: e.students?.name ?? "", email: e.students?.email ?? null });
      }
    }

    // Provision serially to avoid rate limiting.
    let count = 0;
    let linked = 0;
    let skippedNoEmail = 0;
    const errors: string[] = [];
    const failures: { student_id: string; reason: string }[] = [];
    let logins: Map<string, string> | "error" | null = null;     // read on the first "already registered"
    const fail = (id: string, reason: string) => { errors.push(`${id}: ${reason}`); failures.push({ student_id: id, reason }); };

    for (const [studentId, person] of byId) {
      const studentIdStr = String(studentId);
      const email = (person.email || "").trim();
      const password = studentIdStr.slice(-6); // last 6 digits

      if (!email) {
        // No fabricated fallback — see the header note. Naming the cadet and the remedy makes
        // this a task rather than a mystery.
        skippedNoEmail++;
        fail(studentIdStr, "no email address on file — re-import the roster with the registrar's Email column, then provision again.");
        continue;
      }

      const { data: newUser, error: createErr } = await supabaseAdmin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,          // no mail is sent; nothing here can receive one
        app_metadata: { must_change_password: true },
      });

      if (createErr) {
        const code = (createErr as { code?: string }).code;
        if (code === "email_exists" || ALREADY_REGISTERED.test(createErr.message)) {
          // Read once. A failed read is not tried again for each later cadet, which could run past the time limit.
          if (logins === null) logins = await loginsByEmail(supabaseAdmin);
          const why = await linkExistingLogin(supabaseAdmin, logins, studentId, email);
          if (why === null) { linked++; continue; }
          fail(studentIdStr, why);
          continue;
        }
        fail(studentIdStr, createErr.message);
        continue;
      }

      const { error: updateErr } = await supabaseAdmin
        .from("students")
        .update({ auth_user_id: newUser.user.id })
        .eq("student_id", studentId);

      if (updateErr) {
        // The login exists but is unlinked. A second run finds it under "already registered" and links it
        // (linkExistingLogin), so the remedy is to run again, not to make the login by hand.
        fail(studentIdStr, `the login was made but NOT linked to the cadet; use Provision accounts again to link it (${updateErr.message})`);
        continue;
      }

      // The record of who made this login (credential_events, migration 093). The login is made and linked by
      // now, so a failed record does not undo it: it is reported in the function log instead.
      const { error: logErr } = await supabaseAdmin.from("credential_events").insert({
        event: "student_login_created", actor: caller.id,
        course_offering_id: courseOfferingId, target_student: studentId,
      });
      if (logErr) console.error("credential_events: a student_login_created row was not written");

      count++;
    }

    return ok({ success: true, count, linked, errors, failures, skipped_no_email: skippedNoEmail });

  } catch (err) {
    return ok({ error: "Unexpected error: " + (err as Error).message });
  }
});
