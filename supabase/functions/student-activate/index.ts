import {
  corsHeaders,
  createAdminClient,
  jsonResponse,
  normalizeCode,
  schoolIdToInternalEmail,
  sha256Hex,
} from '../_shared/helpers.ts';

const WINDOW_MINUTES = 15;
const MAX_ID_ATTEMPTS = 5;
const MAX_IP_ATTEMPTS = 20;

async function checkRateLimit(
  admin: ReturnType<typeof createAdminClient>,
  key: string,
  maxAttempts: number
): Promise<{ blocked: boolean; retryAfterSec?: number }> {
  const { data: row } = await admin
    .from('auth_rate_limits')
    .select('*')
    .eq('rate_key', key)
    .maybeSingle();

  const now = Date.now();
  if (row?.locked_until && new Date(row.locked_until).getTime() > now) {
    const retryAfterSec = Math.ceil((new Date(row.locked_until).getTime() - now) / 1000);
    return { blocked: true, retryAfterSec };
  }

  if (row && now - new Date(row.window_start).getTime() < WINDOW_MINUTES * 60_000) {
    if (row.attempts >= maxAttempts) {
      return { blocked: true, retryAfterSec: WINDOW_MINUTES * 60 };
    }
  }
  return { blocked: false };
}

async function recordFailure(
  admin: ReturnType<typeof createAdminClient>,
  key: string,
  maxAttempts: number
): Promise<void> {
  const now = new Date();
  const { data: row } = await admin
    .from('auth_rate_limits')
    .select('*')
    .eq('rate_key', key)
    .maybeSingle();

  const withinWindow =
    row && now.getTime() - new Date(row.window_start).getTime() < WINDOW_MINUTES * 60_000;
  const attempts = withinWindow ? row.attempts + 1 : 1;
  const window_start = withinWindow ? row.window_start : now.toISOString();
  const locked_until =
    attempts >= maxAttempts
      ? new Date(now.getTime() + WINDOW_MINUTES * 60_000).toISOString()
      : null;

  await admin.from('auth_rate_limits').upsert({
    rate_key: key,
    attempts,
    window_start,
    locked_until,
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const { mode, schoolId, activationCode, password } = await req.json();
    if (mode !== 'activate' && mode !== 'reactivate') {
      return jsonResponse({ error: 'Invalid activation mode' }, 400);
    }

    const cleanId = String(schoolId ?? '').trim();
    const cleanCode = normalizeCode(String(activationCode ?? ''));
    const rawPassword = String(password ?? '');

    if (!cleanId || !cleanCode || rawPassword.length < 8) {
      return jsonResponse(
        { error: 'School ID, activation code, and a password (8+ characters) are required.' },
        400
      );
    }

    const admin = createAdminClient();
    const ip =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('cf-connecting-ip') ||
      'unknown';
    const ipKey = `act:ip:${ip}`;
    const idKey = `act:id:${cleanId.toLowerCase()}`;

    const ipCheck = await checkRateLimit(admin, ipKey, MAX_IP_ATTEMPTS);
    const idCheck = await checkRateLimit(admin, idKey, MAX_ID_ATTEMPTS);
    if (ipCheck.blocked || idCheck.blocked) {
      return jsonResponse(
        { error: 'Too many failed attempts. Please wait 15 minutes and try again.' },
        429
      );
    }

    const { data: studentRows, error: findErr } = await admin.rpc('find_student_by_school_id', {
      p_school_id: cleanId,
    });

    const student = Array.isArray(studentRows) ? studentRows[0] : null;
    if (findErr || !student) {
      await recordFailure(admin, ipKey, MAX_IP_ATTEMPTS);
      await recordFailure(admin, idKey, MAX_ID_ATTEMPTS);
      return jsonResponse({ error: 'Invalid School ID or activation code.' }, 400);
    }

    const { data: account } = await admin
      .from('student_accounts')
      .select('*')
      .eq('student_id', student.id)
      .maybeSingle();

    if (!account) {
      await recordFailure(admin, idKey, MAX_ID_ATTEMPTS);
      return jsonResponse({ error: 'Student account record not found.' }, 400);
    }

    if (account.status === 'deactivated') {
      return jsonResponse(
        { error: 'This student account has been deactivated. Contact your professor.' },
        403
      );
    }

    if (mode === 'activate') {
      if (account.status === 'active') {
        return jsonResponse(
          { error: 'This account is already active. Please log in with your School ID and password.' },
          409
        );
      }
      if (account.status === 'pending_reactivation') {
        return jsonResponse(
          { error: 'This account requires reactivation. Please use the Reactivate Account page.' },
          409
        );
      }
    } else {
      if (account.status === 'not_activated') {
        return jsonResponse(
          { error: 'This account has not been activated yet. Please use Activate Account.' },
          409
        );
      }
      if (account.status !== 'pending_reactivation') {
        return jsonResponse(
          { error: 'Account recovery has not been requested for this School ID.' },
          400
        );
      }
    }

    const codeHash = await sha256Hex(cleanCode);
    const nowIso = new Date().toISOString();

    const { data: codeRow, error: codeErr } = await admin
      .from('activation_codes')
      .select('id, code_type, expires_at')
      .eq('student_id', student.id)
      .eq('code_hash', codeHash)
      .is('used_at', null)
      .is('invalidated_at', null)
      .gt('expires_at', nowIso)
      .maybeSingle();

    if (codeErr) {
      console.error('activation_codes lookup failed:', codeErr);
      return jsonResponse({ error: `Activation lookup failed: ${codeErr.message}` }, 500);
    }

    if (!codeRow) {
      await recordFailure(admin, ipKey, MAX_IP_ATTEMPTS);
      await recordFailure(admin, idKey, MAX_ID_ATTEMPTS);
      return jsonResponse({ error: 'Invalid or expired School ID or activation code.' }, 400);
    }

    // Atomically consume single-use code before creating/updating auth account
    const { data: consumed, error: consumeErr } = await admin
      .from('activation_codes')
      .update({ used_at: nowIso, code_encrypted: null })
      .eq('id', codeRow.id)
      .is('used_at', null)
      .select('id')
      .maybeSingle();

    if (consumeErr || !consumed) {
      return jsonResponse({ error: 'Activation code has already been used.' }, 409);
    }

    const internalEmail = schoolIdToInternalEmail(student.school_id);
    let authUserId = account.auth_user_id as string | null;

    if (mode === 'activate' && !authUserId) {
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: internalEmail,
        password: rawPassword,
        email_confirm: true,
        user_metadata: {
          full_name: student.full_name,
          school_id: student.school_id,
        },
        app_metadata: {
          role: 'student',
          student_id: student.id,
        },
      });

      if (createErr || !created.user) {
        // Rollback code consumption if user creation fails unexpectedly
        await admin
          .from('activation_codes')
          .update({ used_at: null })
          .eq('id', codeRow.id);
        return jsonResponse({ error: 'Could not activate account. Please try again.' }, 500);
      }
      authUserId = created.user.id;
    } else if (authUserId) {
      const { error: updateErr } = await admin.auth.admin.updateUserById(authUserId, {
        email: internalEmail,
        password: rawPassword,
        email_confirm: true,
        ban_duration: 'none',
      });
      if (updateErr) {
        return jsonResponse({ error: 'Could not update password. Please contact your professor.' }, 500);
      }
      await admin.auth.admin.signOut(authUserId, 'global');
    } else {
      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: internalEmail,
        password: rawPassword,
        email_confirm: true,
        user_metadata: {
          full_name: student.full_name,
          school_id: student.school_id,
        },
        app_metadata: {
          role: 'student',
          student_id: student.id,
        },
      });
      if (createErr || !created.user) {
        return jsonResponse({ error: 'Could not reactivate account.' }, 500);
      }
      authUserId = created.user.id;
    }

    await admin
      .from('student_accounts')
      .update({
        auth_user_id: authUserId,
        status: 'active',
        updated_at: nowIso,
      })
      .eq('id', account.id);

    await admin.from('auth_rate_limits').delete().eq('rate_key', idKey);

    return jsonResponse({
      ok: true,
      message:
        mode === 'activate'
          ? 'Account activated! You can now log in with your School ID and password.'
          : 'Account reactivated with your new password. You can now log in.',
    });
  } catch (err) {
    console.error(err);
    return jsonResponse({ error: 'Unexpected error processing request.' }, 500);
  }
});
