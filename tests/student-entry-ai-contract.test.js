import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

describe("teacher-supervised student entry and Bloom Buddy AI contracts", () => {
  it("restricts practice-session creation to the approved teacher who manages the student", async () => {
    const sql = await readFile(
      "supabase/migrations/20261215000000_teacher_supervised_student_entry_and_buddy.sql",
      "utf8"
    );
    const start = sql.indexOf("create or replace function public.start_student_practice");
    const end = sql.indexOf("revoke all on function public.start_student_practice", start);
    const functionSql = sql.slice(start, end);
    expect(functionSql).toMatch(/public\.is_approved_teacher\(auth\.uid\(\)\)/i);
    expect(functionSql).toMatch(/public\.can_manage_student\(p_student_id\)/i);
    expect(sql).toMatch(/revoke all on function public\.lookup_classroom_roster\(text\) from public, anon, authenticated/i);
    expect(sql).toMatch(/revoke all on function public\.login_student_with_secret\(text, uuid, text\) from public, anon, authenticated/i);
  });

  it("adds private hourly and daily Bloom Buddy request caps", async () => {
    const sql = await readFile(
      "supabase/migrations/20261215000000_teacher_supervised_student_entry_and_buddy.sql",
      "utf8"
    );
    expect(sql).toMatch(/bloom_buddy_request_windows enable row level security/i);
    expect(sql).toMatch(/bloom_buddy_daily_usage enable row level security/i);
    expect(sql).toMatch(/v_count <= 20 and v_daily_count <= 60/i);
    expect(sql).toMatch(/public\.is_valid_practice_session\(p_student_id, p_practice_token\)/i);
  });

  it("keeps provider credentials server-side and protects student input and output", async () => {
    const edge = await readFile("supabase/functions/bloom-buddy/index.ts", "utf8");
    const config = await readFile("supabase/config.toml", "utf8");
    expect(edge).toMatch(/Deno\.env\.get\("OPENAI_API_KEY"\)/);
    expect(edge).toMatch(/OPENAI_ZERO_DATA_RETENTION_CONFIRMED.*=== "true"/);
    expect(edge).toMatch(/store: false/);
    expect(edge).toMatch(/openAiJson\("moderations"[\s\S]*?openAiJson\("responses"[\s\S]*?openAiJson\("moderations"/);
    expect(edge).toMatch(/consume_bloom_buddy_quota/);
    expect(edge).toMatch(/APP_ORIGIN/);
    expect(config).toMatch(/\[functions\.bloom-buddy\]\s+verify_jwt = false/);
  });
});
