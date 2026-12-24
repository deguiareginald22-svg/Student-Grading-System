import { createClient } from '@supabase/supabase-js';

const rawUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const supabaseUrl = rawUrl.replace(/\/rest\/v1$/i, '');
const supabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

function isValidHttpUrl(str) {
  try {
    const u = new URL(str);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export const isSupabaseConfigured = Boolean(isValidHttpUrl(supabaseUrl) && supabaseAnonKey);

let client = null;
if (isSupabaseConfigured && typeof WebSocket !== 'undefined') {
  try {
    client = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
      },
    });
  } catch {
    client = null;
  }
}

export const supabase = client;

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

  let token = accessToken;
  if (token && supabase) {
    const { data } = await supabase.auth.getSession();
    if (data?.session?.access_token) {
      token = data.session.access_token;
    }
  }

  const headers = {
    'Content-Type': 'application/json',
    apikey: supabaseAnonKey,
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let res;
  try {
    res = await fetch(`${supabaseUrl}/functions/v1/${name}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(
      `Could not reach Edge Function "${name}". Make sure the Supabase Edge Functions (admin-actions and student-activate) are deployed.`
    );
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}
