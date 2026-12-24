import { useEffect, useState } from 'react';
import { useNavigate, useOutletContext } from 'react-router-dom';
import { invokeFunction, supabase } from '../lib/supabase';
import { Icon } from './Icons';

export function AdminDashboard({ classes }) {
  const { openAddClass } = useOutletContext();
  const navigate = useNavigate();
  const activeClasses = classes.filter((c) => !c.archived_at);

  const [stats, setStats] = useState({
    students: 0,
    sheets: 0,
    lastImport: null,
  });
  const [selectedClassId, setSelectedClassId] = useState('');

  useEffect(() => {
    if (activeClasses.length > 0 && !selectedClassId) {
      setSelectedClassId(activeClasses[0].id);
    }
  }, [activeClasses, selectedClassId]);

  useEffect(() => {
    let active = true;
    async function loadStats() {
      const [{ count: stuCount }, { count: sheetCount }, { data: imports }] =
        await Promise.all([
          supabase.from('students').select('*', { count: 'exact', head: true }),
          supabase.from('class_sheets').select('*', { count: 'exact', head: true }),
          supabase
            .from('grade_imports')
            .select('filename, imported_at')
            .order('imported_at', { ascending: false })
            .limit(1),
        ]);

      if (active) {
        setStats({
          students: stuCount || 0,
          sheets: sheetCount || 0,
          lastImport: imports && imports[0] ? imports[0] : null,
        });
      }
    }
    loadStats();
    return () => {
      active = false;
    };
  }, [classes]);

  function goToClass(tab = '') {
    const targetId = selectedClassId || activeClasses[0]?.id;
    if (!targetId) {
      openAddClass();
      return;
    }
    navigate(`/admin/class/${targetId}${tab ? `?tab=${tab}` : ''}`);
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Professor Dashboard</h1>
          <div className="muted">Overview of classes, worksheets, and student accounts.</div>
        </div>
      </div>

      <div className="stats-grid">
        <div className="card stat-card">
          <div className="stat-label">Total Classes</div>
          <div className="stat-value">{activeClasses.length}</div>
          <div className="stat-sub">Active classes</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">Total Students</div>
          <div className="stat-value">{stats.students}</div>
          <div className="stat-sub">Unique student records</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">Imported Worksheets</div>
          <div className="stat-value">{stats.sheets}</div>
          <div className="stat-sub">Across all classes</div>
        </div>
        <div className="card stat-card">
          <div className="stat-label">Last Excel Upload</div>
          <div className="stat-value" style={{ fontSize: '1.05rem', marginTop: 8 }}>
            {stats.lastImport ? stats.lastImport.filename : 'None yet'}
          </div>
          <div className="stat-sub">
            {stats.lastImport
              ? new Date(stats.lastImport.imported_at).toLocaleString()
              : 'Upload a workbook inside a class'}
          </div>
        </div>
      </div>

      <section className="card" style={{ padding: 20 }}>
        <h2 style={{ margin: '0 0 12px', fontSize: '1.05rem', color: 'var(--navy-900)' }}>
          Quick Actions
        </h2>

        {activeClasses.length > 0 && (
          <div className="field" style={{ maxWidth: 340, marginBottom: 14 }}>
            <label htmlFor="quick-cls">Target Class</label>
            <select
              id="quick-cls"
              className="select"
              value={selectedClassId}
              onChange={(e) => setSelectedClassId(e.target.value)}
            >
              {activeClasses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="quick-actions">
          <button className="btn btn-primary" onClick={openAddClass}>
            <Icon name="plus" size={16} />
            <span>Add Class</span>
          </button>
          <button className="btn" onClick={() => goToClass('upload')}>
            <Icon name="upload" size={16} />
            <span>Upload Excel File</span>
          </button>
          <button className="btn" onClick={() => navigate('/admin/settings')}>
            <Icon name="users" size={16} />
            <span>Manage Student Accounts</span>
          </button>
          <button className="btn" onClick={() => goToClass('codes')}>
            <Icon name="key" size={16} />
            <span>Export Activation Codes</span>
          </button>
        </div>
      </section>
    </div>
  );
}

const STATUS_BADGE = {
  active: { label: 'Active', cls: 'badge-green' },
  not_activated: { label: 'Not Activated', cls: 'badge-gray' },
  pending_reactivation: { label: 'Pending Reactivation', cls: 'badge-amber' },
  deactivated: { label: 'Deactivated', cls: 'badge-red' },
};

export function AdminSettingsPage({ classes, refreshClasses, session }) {
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [students, setStudents] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [issuedBanner, setIssuedBanner] = useState(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const pageSize = 25;
  const archivedClasses = classes.filter((c) => Boolean(c.archived_at));

  async function loadStudents(targetPage = page, query = search) {
    setLoading(true);
    setError('');
    try {
      const from = targetPage * pageSize;
      const to = from + pageSize - 1;
      let q = supabase
        .from('students')
        .select(
          'id, school_id, full_name, student_accounts(status), class_student_enrollments(id, class_id, classes(name))',
          { count: 'exact' }
        )
        .order('full_name', { ascending: true })
        .range(from, to);

      const trimmed = query.trim();
      if (trimmed) {
        q = q.or(`school_id.ilike.%${trimmed}%,full_name.ilike.%${trimmed}%`);
      }

      const { data, count, error: fetchErr } = await q;
      if (fetchErr) throw fetchErr;
      setStudents(data || []);
      setTotalCount(count || 0);
    } catch (err) {
      setError(err.message || 'Could not load students.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadStudents(page, search);
  }, [page]);

  function handleSearchSubmit(e) {
    e.preventDefault();
    setPage(0);
    loadStudents(0, search);
  }

  async function handleGenerateCode(stu) {
    const acc = Array.isArray(stu.student_accounts)
      ? stu.student_accounts[0]
      : stu.student_accounts;
    const isRecovery = acc?.status === 'active' || acc?.status === 'pending_reactivation';
    if (
      isRecovery &&
      !window.confirm(
        `Generate a recovery code for ${stu.full_name} (${stu.school_id})? This will revoke existing sessions and require them to reactivate.`
      )
    ) {
      return;
    }
    setError('');
    setMsg('');
    try {
      const res = await invokeFunction(
        'admin-actions',
        { action: 'generate_code', studentId: stu.id },
        session.access_token
      );
      setIssuedBanner({
        schoolId: stu.school_id,
        fullName: stu.full_name,
        code: res.code,
        type: res.code_type,
      });
      await loadStudents(page, search);
    } catch (err) {
      setError(err.message || 'Failed to generate activation code.');
    }
  }

  async function handleToggleStatus(stu, currentStatus) {
    const target = currentStatus === 'deactivated' ? 'active' : 'deactivated';
    if (
      target === 'deactivated' &&
      !window.confirm(
        `Deactivate ${stu.full_name} (${stu.school_id})? Their active sessions will be revoked immediately.`
      )
    ) {
      return;
    }
    setError('');
    try {
      await invokeFunction(
        'admin-actions',
        { action: 'set_student_status', studentId: stu.id, status: target },
        session.access_token
      );
      await loadStudents(page, search);
    } catch (err) {
      setError(err.message || 'Failed to update account status.');
    }
  }

  async function handleRemoveEnrollment(enrollmentId, className, studentName) {
    if (
      !window.confirm(
        `Remove ${studentName} from "${className}"? Their global account and other classes will remain intact.`
      )
    ) {
      return;
    }
    const { error: delErr } = await supabase
      .from('class_student_enrollments')
      .delete()
      .eq('id', enrollmentId);
    if (delErr) {
      setError(delErr.message);
      return;
    }
    setMsg(`Removed ${studentName} from ${className}.`);
    await loadStudents(page, search);
  }

  async function handleRestoreClass(cls) {
    const { error: updErr } = await supabase
      .from('classes')
      .update({ archived_at: null })
      .eq('id', cls.id);
    if (updErr) {
      setError(updErr.message);
      return;
    }
    setMsg(`Restored class "${cls.name}".`);
    await refreshClasses();
  }

  async function handleDeleteClassPermanent(cls) {
    if (
      !window.confirm(
        `Permanently delete archived class "${cls.name}" and all its worksheets and grade records? Student global accounts are preserved.`
      )
    ) {
      return;
    }
    const { error: delErr } = await supabase.from('classes').delete().eq('id', cls.id);
    if (delErr) {
      setError(delErr.message);
      return;
    }
    setMsg(`Deleted class "${cls.name}".`);
    await refreshClasses();
  }

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Settings & Student Accounts</h1>
          <div className="muted">
            Manage global student accounts, password recovery codes, enrollments, and archived classes.
          </div>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      {issuedBanner && (
        <div className="alert alert-info">
          <strong>
            {issuedBanner.type === 'recovery' ? 'Recovery Code' : 'Activation Code'} for{' '}
            {issuedBanner.fullName} ({issuedBanner.schoolId}):
          </strong>{' '}
          <span className="code-pill">{issuedBanner.code}</span>{' '}
          <span className="muted">(Share this single-use code with the student.)</span>
        </div>
      )}

      <section className="card" style={{ marginBottom: 20, overflow: 'hidden' }}>
        <div className="workspace-toolbar">
          <strong>Student Accounts ({totalCount})</strong>
          <form onSubmit={handleSearchSubmit} className="toolbar-group">
            <input
              className="input"
              style={{ width: 240, padding: '6px 10px' }}
              placeholder="Search School ID or name..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button className="btn btn-sm btn-primary" type="submit">
              Search
            </button>
          </form>
        </div>

        <div className="sheet-table-wrap">
          <table className="excel-table">
            <thead>
              <tr>
                <th>School ID</th>
                <th>Student Name</th>
                <th>Account Status</th>
                <th>Enrolled Classes</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 20 }}>
                    Loading students...
                  </td>
                </tr>
              ) : students.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 20 }}>
                    No students found. Import an Excel gradebook inside a class to add students.
                  </td>
                </tr>
              ) : (
                students.map((stu) => {
                  const acc = Array.isArray(stu.student_accounts)
                    ? stu.student_accounts[0]
                    : stu.student_accounts;
                  const status = acc?.status || 'not_activated';
                  const badge = STATUS_BADGE[status] || STATUS_BADGE.not_activated;
                  const enrollments = stu.class_student_enrollments || [];

                  return (
                    <tr key={stu.id}>
                      <td>{stu.school_id}</td>
                      <td>{stu.full_name}</td>
                      <td>
                        <span className={`badge ${badge.cls}`}>{badge.label}</span>
                      </td>
                      <td style={{ whiteSpace: 'normal', minWidth: 200 }}>
                        {enrollments.length === 0 ? (
                          <span className="muted">None</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                            {enrollments.map((enr) => (
                              <span
                                key={enr.id}
                                className="badge badge-blue"
                                style={{ gap: 4 }}
                              >
                                {enr.classes?.name || 'Class'}
                                <button
                                  type="button"
                                  title="Remove from this class"
                                  onClick={() =>
                                    handleRemoveEnrollment(
                                      enr.id,
                                      enr.classes?.name || 'Class',
                                      stu.full_name
                                    )
                                  }
                                  style={{
                                    border: 'none',
                                    background: 'transparent',
                                    cursor: 'pointer',
                                    color: 'inherit',
                                    padding: 0,
                                    fontWeight: 700,
                                  }}
                                >
                                  &times;
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="toolbar-group">
                          <button
                            className="btn btn-sm"
                            onClick={() => handleGenerateCode(stu)}
                          >
                            <Icon name="key" size={13} />
                            <span>
                              {status === 'active' || status === 'pending_reactivation'
                                ? 'Recovery Code'
                                : 'New Code'}
                            </span>
                          </button>
                          <button
                            className={`btn btn-sm ${status === 'deactivated' ? 'btn-success' : 'btn-danger'}`}
                            onClick={() => handleToggleStatus(stu, status)}
                          >
                            {status === 'deactivated' ? 'Reactivate' : 'Deactivate'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="workspace-toolbar" style={{ borderTop: '1px solid var(--border)', borderBottom: 'none' }}>
          <span className="muted">
            Page {page + 1} of {totalPages}
          </span>
          <div className="toolbar-group">
            <button
              className="btn btn-sm"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              Previous
            </button>
            <button
              className="btn btn-sm"
              disabled={page + 1 >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
            </button>
          </div>
        </div>
      </section>

      <section className="card" style={{ padding: 18 }}>
        <h2 style={{ margin: '0 0 10px', fontSize: '1.05rem', color: 'var(--navy-900)' }}>
          Archived Classes ({archivedClasses.length})
        </h2>
        {archivedClasses.length === 0 ? (
          <div className="muted">No archived classes.</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {archivedClasses.map((cls) => (
              <div
                key={cls.id}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  padding: '10px 12px',
                  border: '1px solid var(--border)',
                  borderRadius: 7,
                }}
              >
                <div>
                  <strong>{cls.name}</strong>
                  <div className="muted">
                    Archived {new Date(cls.archived_at).toLocaleDateString()}
                  </div>
                </div>
                <div className="toolbar-group">
                  <button className="btn btn-sm" onClick={() => handleRestoreClass(cls)}>
                    Restore
                  </button>
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() => handleDeleteClassPermanent(cls)}
                  >
                    Delete Permanently
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
