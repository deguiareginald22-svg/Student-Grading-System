import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Icon } from './Icons';

export function AdminLayout({ classes, refreshClasses, onLogout }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [showAddClass, setShowAddClass] = useState(false);
  const [className, setClassName] = useState('');
  const [classDesc, setClassDesc] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();

  const activeClasses = classes.filter((c) => !c.archived_at);

  useEffect(() => {
    if (!sidebarOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function onKeyDown(e) {
      if (e.key === 'Escape') setSidebarOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [sidebarOpen]);

  async function handleCreateClass(e) {
    e.preventDefault();
    const trimmed = className.trim();
    if (!trimmed) return;
    setSaving(true);
    setError('');
    try {
      const { data, error: insErr } = await supabase
        .from('classes')
        .insert({ name: trimmed, description: classDesc.trim() })
        .select('id')
        .single();
      if (insErr) throw insErr;

      await refreshClasses();
      setClassName('');
      setClassDesc('');
      setShowAddClass(false);
      setSidebarOpen(false);
      navigate(`/admin/class/${data.id}`);
    } catch (err) {
      setError(err.message || 'Could not create class.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="admin-shell">
      {sidebarOpen && (
        <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} />
      )}

      <aside className={`admin-sidebar ${sidebarOpen ? 'open' : ''}`}>
        <div className="sidebar-header">
          <div className="portal-brand" style={{ fontSize: '0.98rem' }}>
            <Icon name="cap" size={18} />
            <span>College Grade Portal</span>
          </div>
          <button
            className="btn btn-sm sidebar-close-btn"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close navigation"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <nav className="sidebar-nav">
          <NavLink
            to="/admin"
            end
            className={({ isActive }) => `sidebar-item ${isActive ? 'active' : ''}`}
            onClick={() => setSidebarOpen(false)}
          >
            <Icon name="dashboard" size={16} />
            <span className="sidebar-item-text">Dashboard</span>
          </NavLink>

          <div className="sidebar-section-label">Classes</div>

          {activeClasses.length === 0 ? (
            <div style={{ padding: '6px 11px', fontSize: '0.8rem', color: '#94a3b8' }}>
              No classes yet
            </div>
          ) : (
            activeClasses.map((cls) => (
              <NavLink
                key={cls.id}
                to={`/admin/class/${cls.id}`}
                className={({ isActive }) => `sidebar-item ${isActive ? 'active' : ''}`}
                onClick={() => setSidebarOpen(false)}
              >
                <Icon name="book" size={16} />
                <span className="sidebar-item-text">{cls.name}</span>
              </NavLink>
            ))
          )}

          <button
            type="button"
            className="sidebar-item"
            style={{ color: '#93c5fd', marginTop: 4 }}
            onClick={() => {
              setError('');
              setShowAddClass(true);
            }}
          >
            <Icon name="plus" size={16} />
            <span className="sidebar-item-text">Add Class</span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <NavLink
            to="/admin/settings"
            className={({ isActive }) => `sidebar-item ${isActive ? 'active' : ''}`}
            onClick={() => setSidebarOpen(false)}
          >
            <Icon name="settings" size={16} />
            <span className="sidebar-item-text">Settings & Students</span>
          </NavLink>

          <button type="button" className="sidebar-item" onClick={onLogout}>
            <Icon name="logout" size={16} />
            <span className="sidebar-item-text">Logout</span>
          </button>
        </div>
      </aside>

      <div className="admin-content-wrap">
        <header className="mobile-bar">
          <button
            className="btn btn-sm"
            style={{
              background: 'transparent',
              color: '#fff',
              borderColor: 'rgba(255,255,255,0.25)',
            }}
            onClick={() => setSidebarOpen(true)}
            aria-label="Open navigation"
          >
            <Icon name="menu" size={16} />
          </button>
          <span style={{ fontWeight: 700, fontSize: '0.95rem' }}>College Grade Portal</span>
          <button
            className="btn btn-sm"
            style={{
              background: 'transparent',
              color: '#fff',
              borderColor: 'rgba(255,255,255,0.25)',
            }}
            onClick={onLogout}
          >
            Logout
          </button>
        </header>

        <main className="admin-main">
          <Outlet context={{ openAddClass: () => setShowAddClass(true) }} />
        </main>
      </div>

      {showAddClass && (
        <div className="modal-backdrop" onClick={() => setShowAddClass(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Add New Class</h2>
              <button className="btn btn-sm" onClick={() => setShowAddClass(false)}>
                <Icon name="x" size={14} />
              </button>
            </div>
            {error && <div className="alert alert-error">{error}</div>}
            <form onSubmit={handleCreateClass}>
              <div className="field">
                <label htmlFor="new-cls-name">Class Name</label>
                <input
                  id="new-cls-name"
                  className="input"
                  placeholder="e.g. Math 22P - Differential Equations"
                  value={className}
                  onChange={(e) => setClassName(e.target.value)}
                  required
                  autoFocus
                />
              </div>
              <div className="field">
                <label htmlFor="new-cls-desc">Description (optional)</label>
                <input
                  id="new-cls-desc"
                  className="input"
                  placeholder="e.g. First Semester SY 2026-2027"
                  value={classDesc}
                  onChange={(e) => setClassDesc(e.target.value)}
                />
              </div>
              <div className="modal-foot">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowAddClass(false)}
                >
                  Cancel
                </button>
                <button className="btn btn-primary" disabled={saving}>
                  {saving ? 'Creating...' : 'Create Class'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
