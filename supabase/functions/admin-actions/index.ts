import {
  corsHeaders,
  createAdminClient,
  decryptCode,
  encryptCode,
  generateActivationCode,
  jsonResponse,
  requireProfessor,
  sha256Hex,
} from '../_shared/helpers.ts';

async function issueCodeForStudent(
  admin: ReturnType<typeof createAdminClient>,
  studentId: string,
  codeType: 'initial' | 'recovery'
) {
  const now = new Date();
  const nowIso = now.toISOString();
  const days = codeType === 'recovery' ? 14 : 90;
  const expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString();

  // Invalidate any prior unused codes
  await admin
    .from('activation_codes')
    .update({ invalidated_at: nowIso, code_encrypted: null })
    .eq('student_id', studentId)
    .is('used_at', null)
    .is('invalidated_at', null);

  const plainCode = generateActivationCode(8);
  const codeHash = await sha256Hex(plainCode);
  const codeEncrypted = await encryptCode(plainCode);

  const { error } = await admin.from('activation_codes').insert({
    student_id: studentId,
    code_hash: codeHash,
    code_encrypted: codeEncrypted,
    code_type: codeType,
    expires_at: expiresAt,
  });

  if (error) {
    throw error;
  }
  return { code: plainCode, expires_at: expiresAt };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const admin = createAdminClient();
    const authResult = await requireProfessor(req, admin);
    if (authResult instanceof Response) return authResult;

    const body = await req.json();
    const action = body?.action;

    if (action === 'get_class_activation_codes') {
      const classId = String(body.classId || '');
      if (!classId) return jsonResponse({ error: 'classId is required' }, 400);

      const { data: enrollments, error: enrErr } = await admin
        .from('class_student_enrollments')
        .select('student_id, students(id, school_id, full_name, student_accounts(status))')
        .eq('class_id', classId);

      if (enrErr) return jsonResponse({ error: enrErr.message }, 500);

      const students = (enrollments || [])
        .map((e: any) => e.students)
        .filter(Boolean)
        .sort((a: any, b: any) => a.full_name.localeCompare(b.full_name));

      const studentIds = students.map((s: any) => s.id);
      const nowIso = new Date().toISOString();

      let existingCodes: any[] = [];
      if (studentIds.length > 0) {
        const { data: codesData, error: codesErr } = await admin
          .from('activation_codes')
          .select('id, student_id, code_encrypted, code_type, expires_at, created_at')
          .in('student_id', studentIds)
          .is('used_at', null)
          .is('invalidated_at', null)
          .gt('expires_at', nowIso)
          .order('created_at', { ascending: false });
        if (codesErr) {
          return jsonResponse({ error: `Failed to read activation codes: ${codesErr.message}` }, 500);
        }
        existingCodes = codesData || [];
      }

      const codeByStudent = new Map<string, any>();
      for (const c of existingCodes) {
        if (!codeByStudent.has(c.student_id)) {
          codeByStudent.set(c.student_id, c);
        }
      }

      const rows = [];
      for (const s of students) {
        const acc = Array.isArray(s.student_accounts)
          ? s.student_accounts[0]
          : s.student_accounts;
        const status = acc?.status || 'not_activated';

        let code: string | null = null;
        let expiresAt: string | null = null;
        let codeType: string | null = null;

        const existing = codeByStudent.get(s.id);
        if (status === 'not_activated') {
          if (existing?.code_encrypted) {
            code = await decryptCode(existing.code_encrypted);
            expiresAt = existing.expires_at;
            codeType = existing.code_type;
          }
          if (!code) {
            const issued = await issueCodeForStudent(admin, s.id, 'initial');
            code = issued.code;
            expiresAt = issued.expires_at;
            codeType = 'initial';
          }
        } else if (status === 'pending_reactivation' && existing?.code_encrypted) {
          code = await decryptCode(existing.code_encrypted);
          expiresAt = existing.expires_at;
          codeType = existing.code_type;
        }

        rows.push({
          student_id: s.id,
          school_id: s.school_id,
          full_name: s.full_name,
          status,
          activation_code: code,
          code_type: codeType,
          expires_at: expiresAt,
        });
      }

      return jsonResponse({ rows });
    }

    if (action === 'generate_code') {
      const studentId = String(body.studentId || '');
      if (!studentId) return jsonResponse({ error: 'studentId is required' }, 400);

      const { data: account, error: accErr } = await admin
        .from('student_accounts')
        .select('id, auth_user_id, status')
        .eq('student_id', studentId)
        .maybeSingle();

      if (accErr || !account) {
        return jsonResponse({ error: 'Student account not found' }, 404);
      }

      const isRecovery = Boolean(account.auth_user_id) || account.status === 'active' || account.status === 'pending_reactivation';
      const codeType: 'initial' | 'recovery' = isRecovery ? 'recovery' : 'initial';
      const issued = await issueCodeForStudent(admin, studentId, codeType);

      let nextStatus = account.status;
      if (isRecovery) {
        nextStatus = 'pending_reactivation';
        await admin
          .from('student_accounts')
          .update({ status: 'pending_reactivation', updated_at: new Date().toISOString() })
          .eq('id', account.id);

        if (account.auth_user_id) {
          await admin.auth.admin.signOut(account.auth_user_id, 'global');
        }
      } else if (account.status === 'deactivated') {
        nextStatus = 'not_activated';
        await admin
          .from('student_accounts')
          .update({ status: 'not_activated', updated_at: new Date().toISOString() })
          .eq('id', account.id);
      }

      return jsonResponse({
        student_id: studentId,
        code: issued.code,
        code_type: codeType,
        expires_at: issued.expires_at,
        status: nextStatus,
      });
    }

    if (action === 'set_student_status') {
      const studentId = String(body.studentId || '');
      const targetStatus = body.status === 'deactivated' ? 'deactivated' : 'active';
      if (!studentId) return jsonResponse({ error: 'studentId is required' }, 400);

      const { data: account } = await admin
        .from('student_accounts')
        .select('id, auth_user_id, status')
        .eq('student_id', studentId)
        .maybeSingle();

      if (!account) return jsonResponse({ error: 'Student account not found' }, 404);

      const nowIso = new Date().toISOString();
      if (targetStatus === 'deactivated') {
        await admin
          .from('student_accounts')
          .update({ status: 'deactivated', updated_at: nowIso })
          .eq('id', account.id);

        await admin
          .from('activation_codes')
          .update({ invalidated_at: nowIso, code_encrypted: null })
          .eq('student_id', studentId)
          .is('used_at', null)
          .is('invalidated_at', null);

        if (account.auth_user_id) {
          await admin.auth.admin.updateUserById(account.auth_user_id, {
            ban_duration: '876000h',
          });
          await admin.auth.admin.signOut(account.auth_user_id, 'global');
        }
        return jsonResponse({ status: 'deactivated' });
      } else {
        const nextStatus = account.auth_user_id ? 'active' : 'not_activated';
        await admin
          .from('student_accounts')
          .update({ status: nextStatus, updated_at: nowIso })
          .eq('id', account.id);

        if (account.auth_user_id) {
          await admin.auth.admin.updateUserById(account.auth_user_id, {
            ban_duration: 'none',
          });
        }
        return jsonResponse({ status: nextStatus });
      }
    }

    return jsonResponse({ error: 'Unknown action' }, 400);
  } catch (err) {
    console.error(err);
    return jsonResponse({ error: 'Internal server error' }, 500);
  }
});
