import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handle } from "./handler.js";

// gemini-course-proxy — the server half of the course-key tutor pages (site/gemini-course/<course>/<slug>.html).
// All the logic is in handler.js and tutor.js (tested offline by tests/app-schema/test-gemini-course-proxy.mjs);
// this file only builds the service-role client and maps each database step to one query.
//
// The service-role client reads and writes only the tables migration 094 made for this function, and calls
// app.course_ai_gate, app.course_ai_key_value and app.department_ai_key_value (migration 100, called only when the gate
// says the class uses the department key), whose EXECUTE is service_role only. The key value is held in a
// local variable for one request and goes to Google in one header. It is never logged and never returned.
//
// Deploy: scripts/staging/deploy_functions.py --only gemini-course-proxy (verify_jwt true). Needs migration 094.

const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { db: { schema: "app" }, auth: { persistSession: false } },
);

function must<T>(r: { data: T; error: unknown }): T {
  if (r.error) throw new Error((r.error as { message?: string }).message || "database error");
  return r.data;
}

const deps = {
  getUser: async (jwt: string) => {
    const { data, error } = await admin.auth.getUser(jwt);
    return error || !data?.user ? null : { id: data.user.id, app_metadata: data.user.app_metadata || {} };
  },
  gate: async (uid: string, slug: string) =>
    must(await admin.rpc("course_ai_gate", { p_auth_user: uid, p_slug: slug })),
  keyValue: async (offering: string) =>
    must(await admin.rpc("course_ai_key_value", { p_offering: offering })) as string | null,
  departmentKeyValue: async () => must(await admin.rpc("department_ai_key_value")) as string | null,
  bundle: async (slug: string) =>
    must(await admin.from("tutor_bundles").select("bundle_sha256, bundle").eq("activity_slug", slug).maybeSingle()),
  getCache: async (offering: string, sha: string, model: string) =>
    must(await admin.from("tutor_caches").select("*").eq("course_offering_id", offering)
      .eq("bundle_sha256", sha).eq("model", model).maybeSingle()),
  putCache: async (row: Record<string, unknown>) => {
    must(await admin.from("tutor_caches").upsert(row, { onConflict: "course_offering_id,bundle_sha256,model" }));
  },
  killCache: async (offering: string, sha: string, model: string) => {
    must(await admin.from("tutor_caches").update({ is_dead: true }).eq("course_offering_id", offering)
      .eq("bundle_sha256", sha).eq("model", model));
  },
  openSession: async (uid: string, offering: string, slug: string) =>
    must(await admin.from("tutor_sessions").select("*").eq("auth_user_id", uid)
      .eq("course_offering_id", offering).eq("activity_slug", slug).in("status", ["open", "reported"])
      .order("started_at", { ascending: false }).limit(1).maybeSingle()),
  countSessions: async (uid: string, offering: string, slug: string) => {
    // A try closed because the lesson was updated under it is not counted: the cadet did not use it up.
    const r = await admin.from("tutor_sessions").select("id", { count: "exact", head: true }).eq("auth_user_id", uid)
      .eq("course_offering_id", offering).eq("activity_slug", slug).not("flags", "cs", '{"bundle_changed":true}');
    if (r.error) throw new Error(r.error.message || "database error");
    return r.count ?? 0;
  },
  getSession: async (id: string) =>
    must(await admin.from("tutor_sessions").select("*").eq("id", id).maybeSingle()),
  insertSession: async (row: Record<string, unknown>) =>
    must(await admin.from("tutor_sessions").insert(row).select("*").single()),
  claim: async (id: string, tutorTurns: number, nowIso: string, untilIso: string) => {
    const r = must(await admin.from("tutor_sessions").update({ busy_until: untilIso })
      .eq("id", id).eq("tutor_turns", tutorTurns).eq("status", "open")
      .or(`busy_until.is.null,busy_until.lt.${nowIso}`).select("id"));
    return Array.isArray(r) && r.length === 1;
  },
  save: async (id: string, patch: Record<string, unknown>) => {
    must(await admin.from("tutor_sessions").update({ ...patch, busy_until: null }).eq("id", id));
  },
  logUsage: async (row: Record<string, unknown>) => {
    const r = await admin.from("course_ai_usage").insert(row);
    // Fail closed: a call whose cost is not recorded would slip past the caps, so the request stops here. The
    // handler frees the session first, and the cadet's text is still in their box to send again.
    if (r.error) {
      console.log(JSON.stringify({ fn: "gemini-course-proxy", usage_write_failed: r.error.message }));
      throw new Error("usage row not written");
    }
  },
  fetch: (url: string, init: RequestInit) => fetch(url, init),
  now: () => new Date(),
  sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
  log: (o: unknown) => console.log(JSON.stringify(o)),
};

serve((req: Request) => handle(req, deps));
