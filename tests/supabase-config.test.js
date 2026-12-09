import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSupabaseClient,
  resetSupabaseClientForTests,
  SupabaseConfigurationError,
  requireSupabase,
} from "../js/supabase.js";

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn((url, key, options) => ({ url, key, options })),
}));

describe("Supabase client configuration", () => {
  afterEach(() => {
    resetSupabaseClientForTests();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does not create a client when public configuration is absent", () => {
    vi.stubEnv("VITE_SUPABASE_URL", "");
    vi.stubEnv("VITE_SUPABASE_PUBLISHABLE_KEY", "");
    expect(createSupabaseClient({})).toBeNull();
    expect(() => requireSupabase()).toThrow(SupabaseConfigurationError);
    expect(() => requireSupabase()).toThrow(/project-root \.env\.local/i);
    expect(() => requireSupabase()).toThrow(/VITE_SUPABASE_PUBLISHABLE_KEY/i);
    expect(() => requireSupabase()).toThrow(/never use a service-role key/i);
  });

  it("enables persisted refreshable Auth sessions using only the public key", () => {
    const client = createSupabaseClient({
      VITE_SUPABASE_URL: "https://project.supabase.co",
      VITE_SUPABASE_PUBLISHABLE_KEY: "publishable-key",
    });
    expect(client.key).toBe("publishable-key");
    expect(client.options.auth).toEqual({
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    });
  });

  it("rejects malformed or insecure remote URLs", () => {
    expect(() => createSupabaseClient({
      VITE_SUPABASE_URL: "not a url",
      VITE_SUPABASE_PUBLISHABLE_KEY: "key",
    })).toThrow(/valid HTTPS URL/i);
    expect(() => createSupabaseClient({
      VITE_SUPABASE_URL: "http://example.com",
      VITE_SUPABASE_PUBLISHABLE_KEY: "key",
    })).toThrow(/must use HTTPS/i);
  });

  it("allows HTTP only for local Supabase loopback URLs", () => {
    for (const url of [
      "http://localhost:54321",
      "http://127.0.0.1:54321",
      "http://[::1]:54321",
    ]) {
      expect(createSupabaseClient({
        VITE_SUPABASE_URL: url,
        VITE_SUPABASE_PUBLISHABLE_KEY: "local-publishable-key",
      }).url).toBe(url);
    }

    expect(() => createSupabaseClient({
      VITE_SUPABASE_URL: "http://example.com",
      VITE_SUPABASE_PUBLISHABLE_KEY: "key",
    })).toThrow(/must use HTTPS/i);
    expect(() => createSupabaseClient({
      VITE_SUPABASE_URL: "ftp://localhost:54321",
      VITE_SUPABASE_PUBLISHABLE_KEY: "key",
    })).toThrow(/must use HTTPS/i);
  });
});
