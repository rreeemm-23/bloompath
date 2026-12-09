import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = (origin: string | null) => {
  const allowedOrigin = Deno.env.get("APP_ORIGIN");
  if (!origin || !allowedOrigin || origin !== allowedOrigin) return null;
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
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
    return response({ error: "A signed-in session is required." }, 401, cors);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const publishableKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !publishableKey || !serviceRoleKey) {
    console.error("Account deletion function is missing server configuration.");
    return response({ error: "Account deletion is not configured." }, 503, cors);
  }

  const userClient = createClient(supabaseUrl, publishableKey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userData, error: userError } = await userClient.auth.getUser();
  if (userError || !userData.user) {
    return response({ error: "The sign-in session is not valid. Please sign in again." }, 401, cors);
  }

  try {
    const encodedPayload = authorization.slice("Bearer ".length).split(".")[1];
    const normalizedPayload = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(normalizedPayload.padEnd(Math.ceil(normalizedPayload.length / 4) * 4, "=")));
    const authTime = Number(payload.auth_time);
    const ageSeconds = Date.now() / 1000 - authTime;
    if (!Number.isFinite(authTime) || ageSeconds < -60 || ageSeconds > 300) {
      return response({ error: "Sign in again before deleting your account." }, 403, cors);
    }
  } catch {
    return response({ error: "Could not verify the recent sign-in. Please sign in again." }, 401, cors);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: ownedStudents, error: ownershipError } = await adminClient
    .from("students")
    .select("id")
    .eq("owner_id", userData.user.id)
    .limit(1);
  if (ownershipError) {
    console.error("Could not verify student ownership before account deletion.", ownershipError);
    return response({ error: "We could not verify student ownership. No account data was deleted." }, 500, cors);
  }
  if (ownedStudents?.length) {
    return response(
      { error: "Transfer every owned student to another adult before deleting this account. Student history will be retained." },
      409,
      cors,
    );
  }

  const { error: deletionError } = await adminClient.auth.admin.deleteUser(userData.user.id);
  if (deletionError) {
    console.error("Supabase Auth account deletion failed.", deletionError);
    return response({ error: "Account deletion failed. Your sign-in remains available; contact the site administrator if this continues." }, 500, cors);
  }
  return response({ deleted: true }, 200, cors);
});
