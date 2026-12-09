import { createClient } from "@supabase/supabase-js";

let client;

export const SUPABASE_SETUP_MESSAGE =
  "BloomPath needs Supabase setup. In the project-root .env.local, set VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY from your existing Supabase project's Settings > API, then restart Vite. Never use a service-role key.";

export class SupabaseConfigurationError extends Error {
  constructor() {
    super(SUPABASE_SETUP_MESSAGE);
    this.name = "SupabaseConfigurationError";
  }
}

export function createSupabaseClient(env = import.meta.env) {
  const url = env.VITE_SUPABASE_URL?.trim();
  const key = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  if (!url || !key) return null;

  let parsedUrl;
  try {
    parsedUrl = new URL(url);
  } catch {
    throw new Error("VITE_SUPABASE_URL must be a valid HTTPS URL.");
  }
  const isLoopbackHost = ["localhost", "127.0.0.1", "[::1]"].includes(
    parsedUrl.hostname.toLowerCase()
  );
  if (parsedUrl.protocol !== "https:" && !(parsedUrl.protocol === "http:" && isLoopbackHost)) {
    throw new Error("VITE_SUPABASE_URL must use HTTPS except for local loopback HTTP.");
  }

  return createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
}

export function getSupabase() {
  if (!client) client = createSupabaseClient();
  return client;
}

export function requireSupabase() {
  const supabase = getSupabase();
  if (!supabase) throw new SupabaseConfigurationError();
  return supabase;
}

export function isSupabaseConfigured() {
  return getSupabase() !== null;
}

export function resetSupabaseClientForTests() {
  client = undefined;
}
