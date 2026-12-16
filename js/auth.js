import { clearActiveStudent } from "./students.js";
import { requireSupabase } from "./supabase.js";

const MIN_PASSWORD_LENGTH = 10;

function validateCredentials(email, password) {
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    throw new Error("Please enter a valid email address.");
  }
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Please use a password with at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
}

function adultAuthRedirect() {
  const selectedRole = new URLSearchParams(window.location.search).get("role");
  const role = selectedRole === "teacher" ? "teacher" : "parent";
  return new URL(`pages/login.html?role=${role}`, window.location.origin).href;
}

export async function registerAdult({ email, password, fullName }) {
  validateCredentials(email, password);
  const name = typeof fullName === "string" ? fullName.trim() : "";
  if (!name || name.length > 100) throw new Error("Please enter a name of 1 to 100 characters.");
  const accountRole = new URLSearchParams(window.location.search).get("role") === "teacher"
    ? "teacher"
    : "parent";

  const { data, error } = await requireSupabase().auth.signUp({
    email: email.trim(),
    password,
    options: {
      data: { full_name: name, account_role: accountRole },
      emailRedirectTo: adultAuthRedirect(),
    },
  });
  if (error) throw error;
  return data;
}

export function normalizeAdultLoginIdentifier(identifier) {
  if (typeof identifier !== "string") return "";
  const trimmed = identifier.trim().toLowerCase();
  if (!trimmed) return "";
  if (trimmed.includes("@")) return trimmed;
  const cleanUser = trimmed.replace(/\s+/g, "");
  return `${cleanUser}@bloompath.test`;
}

export async function signIn(email, password) {
  if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password) {
    throw new Error("Please enter your username/email and password.");
  }
  const { data, error } = await requireSupabase().auth.signInWithPassword({
    email: normalizeAdultLoginIdentifier(email),
    password,
  });
  if (error) throw error;
  return data;
}

export async function signOut() {
  const { error } = await requireSupabase().auth.signOut();
  if (error) throw error;
  if (!clearActiveStudent()) {
    throw new Error("You signed out, but the browser could not clear all student session data.");
  }
}

export async function getSession() {
  const { data, error } = await requireSupabase().auth.getSession();
  if (error) throw error;
  return data.session;
}

export async function getMyProfile() {
  const session = await getSession();
  if (!session) throw new Error("Sign in to load your account.");
  const { data, error } = await requireSupabase()
    .from("profiles")
    .select("id, full_name, account_role, created_at")
    .eq("id", session.user.id)
    .single();
  if (error) throw error;
  return data;
}

export async function ensureMyProfile(preferredRole = null) {
  const role = preferredRole === "teacher" || preferredRole === "parent" ? preferredRole : null;
  const { data, error } = await requireSupabase().rpc("ensure_my_profile", {
    p_preferred_role: role,
  });
  if (error) throw error;
  return data;
}

export async function updateMyProfile(fullName) {
  const name = typeof fullName === "string" ? fullName.trim() : "";
  if (!name || name.length > 100) throw new Error("Name must be between 1 and 100 characters.");
  const { data, error } = await requireSupabase().rpc("update_my_profile", {
    p_full_name: name,
  });
  if (error) throw error;
  return data;
}

export function onAuthStateChange(callback) {
  const { data, error } = requireSupabase().auth.onAuthStateChange((_event, session) => {
    callback(session);
  });
  if (error) throw error;
  return () => data.subscription.unsubscribe();
}

export async function requestPasswordReset(email) {
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    throw new Error("Please enter a valid email address.");
  }
  const redirectTo = adultAuthRedirect();
  const { error } = await requireSupabase().auth.resetPasswordForEmail(email.trim(), { redirectTo });
  if (error) throw error;
}

export async function updatePassword(password) {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Please use a password with at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const { error } = await requireSupabase().auth.updateUser({ password });
  if (error) throw error;
}

export async function deleteAdultAccount(password) {
  if (typeof password !== "string" || !password) throw new Error("Enter your current password to confirm deletion.");
  const supabase = requireSupabase();
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  if (sessionError) throw sessionError;
  const email = sessionData.session?.user?.email;
  if (!email) throw new Error("Sign in again before deleting this account.");

  const { error: reauthError } = await supabase.auth.signInWithPassword({ email, password });
  if (reauthError) throw new Error("The current password did not match.");
  const { error } = await supabase.functions.invoke("delete-account", { method: "POST" });
  if (error) throw error;

  const { error: localSignOutError } = await supabase.auth.signOut({ scope: "local" });
  if (localSignOutError) console.error("Deleted account but could not clear the local session.", localSignOutError);
  clearActiveStudent();
}
