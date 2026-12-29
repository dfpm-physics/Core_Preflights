import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { handle } from "./handler.js";

// aggregate-lesson — writes the iPREP lesson summary with the course's AI key, and records the First In award.
// All the logic is in handler.js, summarize.js and prompt.js (tested offline by
// tests/app-schema/test-aggregate-lesson.mjs); this file only builds the service-role client and maps each database
// step to one call.
//
// The service-role client calls the four app.aggregation_* functions (migration 102), app.course_ai_key_value and
// app.department_ai_key_value (EXECUTE service_role only), and inserts course_ai_usage rows. The key value is held in
// a local variable for one run and goes to Google in one header. It is never logged and never returned.
//
// The calls to Google run after the page has its answer, kept alive by EdgeRuntime.waitUntil.
//
// Deploy: scripts/staging/deploy_functions.py --only aggregate-lesson (verify_jwt true). Needs migration 102.

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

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
  inputs: async (ao: string, uid: string) =>
    must(await admin.rpc("aggregation_inputs", { p_ao: ao, p_auth_user: uid })),
  start: async (ao: string, uid: string, trigger: string, awardKey: string | null) =>
    must(await admin.rpc("aggregation_start", { p_ao: ao, p_auth_user: uid, p_trigger: trigger, p_award_key: awardKey })),
  save: async (run: string, patch: unknown, summary: string, detail: unknown, status: string) => {
    must(await admin.rpc("aggregation_save", { p_run: run, p_patch: patch, p_summary: summary, p_detail: detail, p_status: status }));
  },
  fail: async (run: string, error: string, detail: unknown) => {
    must(await admin.rpc("aggregation_fail", { p_run: run, p_error: error, p_detail: detail }));
  },
  keyValue: async (offering: string) =>
    must(await admin.rpc("course_ai_key_value", { p_offering: offering })) as string | null,
  departmentKeyValue: async () => must(await admin.rpc("department_ai_key_value")) as string | null,
  logUsage: async (row: Record<string, unknown>) => {
    const r = await admin.from("course_ai_usage").insert(row);
    // Fail closed: a call whose cost is not recorded would slip past the caps, so the run stops here.
    if (r.error) {
      console.log(JSON.stringify({ fn: "aggregate-lesson", usage_write_failed: r.error.message }));
      throw new Error("usage row not written");
    }
  },
  fetch: (url: string, init: RequestInit) => fetch(url, init),
  now: () => new Date(),
  log: (o: unknown) => console.log(JSON.stringify(o)),
  background: (p: Promise<unknown>) => {
    if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(p);
  },
};

serve((req: Request) => handle(req, deps));
