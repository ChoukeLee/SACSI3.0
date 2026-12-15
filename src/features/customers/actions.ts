"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentUser, requirePermission } from "@/lib/auth";
import type { CustomerRow } from "@/types/database";

// ── Form input types (only the fields a user can fill in) ──

export interface CustomerFormInput {
  name: string;
  gender?: string | null;
  document_type?: string | null;
  document_no_plain?: string;
  phone?: string | null;
  notes?: string | null;
}

// ── Encryption placeholders ──
// Centralized here so no page hardcodes encryption logic.
// Replace with pgcrypto or app-layer encryption when ready.

async function encryptDocumentNo(plaintext: string): Promise<string> {
  // TODO: replace with real encryption (pgcrypto or libsodium)
  return plaintext;
}

async function decryptDocumentNo(encrypted: string): Promise<string> {
  // TODO: replace with real decryption
  return encrypted;
}

// ── CRUD ──

export async function createCustomer(
  input: CustomerFormInput,
): Promise<{ success: boolean; data?: CustomerRow; error?: string }> {
  requirePermission(await getCurrentUser(), "customers:write");
  const supabase = await createClient();

  if (!input.name || input.name.trim().length < 2) {
    return { success: false, error: "姓名至少需要 2 个字符。" };
  }

  const encrypted = input.document_no_plain
    ? await encryptDocumentNo(input.document_no_plain)
    : null;

  const { data, error } = await supabase.rpc("customer_profile_save_rpc", {
    p_operation: "create",
    p_customer_id: null,
    p_expected_updated_at: null,
    p_patch: {
      name: input.name.trim(),
      gender: input.gender ?? null,
      document_type: input.document_type ?? null,
      encrypted_document_no: encrypted,
      phone: input.phone ?? null,
      notes: input.notes ?? null,
    },
  });

  if (error || !data) return { success: false, error: "客户资料未能核验保存，请刷新核对。" };

  revalidatePath("/customers");
  revalidatePath("/fr/customers");

  return { success: true, data };
}
export async function updateCustomer(
  id: string,
  input: CustomerFormInput,
  expectedUpdatedAt?: string,
): Promise<{ success: boolean; data?: CustomerRow; error?: string }> {
  requirePermission(await getCurrentUser(), "customers:write");
  const supabase = await createClient();

  const update: Record<string, unknown> = {};

  if (input.name !== undefined) {
    if (!input.name || input.name.trim().length < 2) {
      return { success: false, error: "姓名至少需要 2 个字符。" };
    }
    update.name = input.name.trim();
  }
  if (input.gender !== undefined) update.gender = input.gender;
  if (input.document_type !== undefined) update.document_type = input.document_type;
  if (input.document_no_plain !== undefined) {
    update.encrypted_document_no = input.document_no_plain
      ? await encryptDocumentNo(input.document_no_plain)
      : null;
  }
  if (input.phone !== undefined) update.phone = input.phone;
  if (input.notes !== undefined) update.notes = input.notes;

  const { data, error } = await supabase.rpc("customer_profile_save_rpc", {
    p_operation: "update",
    p_customer_id: id,
    p_patch: update,
    p_expected_updated_at: expectedUpdatedAt ?? null,
  });

  if (error) return { success: false, error: "客户资料未能核验保存，请刷新核对。" };
  if (!data) return { success: false, error: "客户资料已变化或不可访问，请刷新后重试。" };

  revalidatePath("/customers");
  revalidatePath("/fr/customers");
  revalidatePath("/cimac", "layout");
  revalidatePath("/fr/cimac", "layout");
  revalidatePath(`/customers/${id}`);
  revalidatePath(`/fr/customers/${id}`);

  return { success: true, data };
}
