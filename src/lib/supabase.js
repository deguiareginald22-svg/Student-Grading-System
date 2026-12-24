import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || '';
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || '';

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    })
  : null;

/**
 * Deterministic internal email derived from a student's School ID.
 * Never shown to students as an actual email address.
 */
export function schoolIdToInternalEmail(schoolId) {
  const normalized = String(schoolId ?? '').trim().toLowerCase();
  const bytes = new TextEncoder().encode(normalized);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `s.${hex}@student.gradeportal.example`;
}

/**
 * Sanitize Supabase auth error messages so internal synthetic email details are never shown to students.
 */
export function sanitizeStudentAuthError(message) {
  if (!message) return 'Authentication failed. Please check your School ID and password.';
  const lower = message.toLowerCase();
  if (lower.includes('invalid login credentials')) {
    return 'Invalid School ID or password.';
  }
  if (lower.includes('banned') || lower.includes('user is banned')) {
    return 'Your account is currently deactivated. Please contact your professor.';
  }
  if (lower.includes('email')) {
    return 'Invalid School ID or password.';
  }
  return message;
}

export async function invokeFunction(name, payload, accessToken = null) {
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Supabase is not configured. Check your .env file.');
  }

  const headers = {
    'Content-Type': 'application/json',
    apikey: supabaseAnonKey,
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }

  const res = await fetch(`${supabaseUrl}/functions/v1/${name}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}
