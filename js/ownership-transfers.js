import { requireSupabase } from "./supabase.js";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function makeTransferCode() {
  const random = new Uint8Array(24);
  crypto.getRandomValues(random);
  return Array.from(random, (value) => CODE_ALPHABET[value % CODE_ALPHABET.length]).join("");
}

async function hashTransferCode(code) {
  const bytes = new TextEncoder().encode(code.trim().toUpperCase());
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function requestOwnershipTransfer({
  studentId,
  recipientEmail,
  expiresInHours = 72,
}) {
  if (typeof recipientEmail !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail.trim())) {
    throw new Error("Enter the receiving Teacher's email address.");
  }
  if (!Number.isInteger(expiresInHours) || expiresInHours < 1 || expiresInHours > 168) {
    throw new Error("Transfer expiry must be between 1 hour and 7 days.");
  }
  const code = makeTransferCode();
  const codeHash = await hashTransferCode(code);
  const { data, error } = await requireSupabase().rpc("request_ownership_transfer", {
    p_student_id: studentId,
    p_recipient_email: recipientEmail.trim().toLowerCase(),
    p_code_hash: codeHash,
    p_expires_in_hours: expiresInHours,
  });
  if (error) throw error;
  return { code, transfer: Array.isArray(data) ? data[0] : data };
}

export async function acceptOwnershipTransfer(code) {
  if (typeof code !== "string" || code.trim().length < 16 || code.trim().length > 64) {
    throw new Error("Enter a valid ownership transfer code.");
  }
  const { data, error } = await requireSupabase().rpc("accept_ownership_transfer", {
    p_code_hash: await hashTransferCode(code),
  });
  if (error) throw error;
  return data;
}

export async function cancelOwnershipTransfer(transferId) {
  const { data, error } = await requireSupabase().rpc("cancel_ownership_transfer", {
    p_transfer_id: transferId,
  });
  if (error) throw error;
  return data;
}
