import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = (origin: string | null) => {
  if (!origin) return null;
  const rawAllowed = Deno.env.get("APP_ORIGIN") || "";
  const allowedList = rawAllowed
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const isLocalDev = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
  if (!allowedList.includes(origin) && !isLocalDev) return null;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
};

function response(body: unknown, status: number, headers: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}

Deno.serve(async (request: Request) => {
  const cors = corsHeaders(request.headers.get("Origin"));
  if (!cors) return response({ error: "Origin is not allowed." }, 403, {});
  if (request.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (request.method !== "POST") return response({ error: "Method not allowed." }, 405, cors);

  const authorization = request.headers.get("Authorization");
  if (!authorization?.startsWith("Bearer ")) {
    return response({ error: "A signed-in teacher session is required." }, 401, cors);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const publishableKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !publishableKey || !serviceRoleKey) {
    console.error("Parent-account function is missing server configuration.");
    return response({ error: "Parent account creation is not configured." }, 503, cors);
  }

  const userClient = createClient(supabaseUrl, publishableKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return response({ error: "The sign-in session is not valid. Please sign in again." }, 401, cors);
  }

  const { data: profile, error: profileError } = await userClient
    .from("profiles")
    .select("account_role")
    .eq("id", userData.user.id)
    .single();
  if (profileError || profile?.account_role !== "teacher") {
    return response({ error: "Only a teacher account can create a parent account." }, 403, cors);
  }

  const { data: approved, error: approvalError } = await userClient.rpc("is_approved_teacher", {
    p_user_id: userData.user.id,
  });
  if (approvalError) {
    console.error("Could not verify teacher access.", approvalError.code);
    return response({ error: "Teacher access could not be verified." }, 503, cors);
  }
  if (!approved) return response({ error: "Teacher access is not active." }, 403, cors);

  let body: Record<string, unknown> | null;
  try {
    body = await request.json();
  } catch {
    return response({ error: "Enter the parent's email, password, and student." }, 400, cors);
  }

  const studentId = typeof body?.studentId === "string" ? body.studentId : "";
  const rawEmail = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const email = rawEmail && !rawEmail.includes("@") && /^[a-z0-9._-]+$/.test(rawEmail)
    ? `${rawEmail}@bloompath.test`
    : rawEmail;
  const password = typeof body?.password === "string" ? body.password : "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(studentId)) {
    return response({ error: "Choose a valid student." }, 400, cors);
  }
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return response({ error: "Enter a valid parent email address." }, 400, cors);
  }
  if (password.length < 10 || password.length > 128) {
    return response({ error: "Use a password between 10 and 128 characters." }, 400, cors);
  }

  const { data: student, error: studentError } = await userClient
    .from("students")
    .select("id, owner_id, is_active")
    .eq("id", studentId)
    .maybeSingle();
  if (studentError) {
    console.error("Could not verify the selected student.", studentError.code);
    return response({ error: "The selected student could not be verified." }, 503, cors);
  }
  if (!student || student.owner_id !== userData.user.id || !student.is_active) {
    return response({ error: "Choose an active student in your own classroom." }, 403, cors);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const displayName = email.split("@")[0].slice(0, 100) || "Parent";
  const { data: created, error: createError } = await adminClient.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: displayName, account_role: "parent" },
  });
  if (createError || !created.user) {
    const duplicateEmail = /already|exists|email_exists/i.test(createError?.code || createError?.message || "");
    if (!duplicateEmail) console.error("Parent Auth account creation failed.", createError?.status, createError?.code);
    return response(
      { error: duplicateEmail
        ? "That email already has a BloomPath account. Use a new email address."
        : "The parent account could not be created." },
      duplicateEmail ? 409 : 500,
      cors,
    );
  }

  const { error: linkError } = await adminClient.rpc("create_parent_student_link", {
    p_teacher_id: userData.user.id,
    p_student_id: student.id,
    p_parent_id: created.user.id,
  });
  if (linkError) {
    const { error: cleanupError } = await adminClient.auth.admin.deleteUser(created.user.id);
    if (cleanupError) {
      console.error("Could not clean up an unlinked parent account.", cleanupError.status, cleanupError.code);
    }
    console.error("Could not link the created parent account.", linkError.code);
    return response({ error: "The parent account could not be linked. No credentials were returned." }, 500, cors);
  }

  return response({ parent: { id: created.user.id, email: created.user.email } }, 201, cors);
});
