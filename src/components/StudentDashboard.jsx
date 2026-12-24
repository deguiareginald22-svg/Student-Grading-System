import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { Icon } from './Icons';

export function StudentDashboard({ studentProfile, onLogout }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [data, setData] = useState({ student: studentProfile, cards: [] });

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const { data: res, error: rpcErr } = await supabase.rpc('get_my_grade_cards');
        if (rpcErr) throw rpcErr;
        if (active && res) {
          setData(res);
        }
      } catch (err) {
        if (active) setError(err.message || 'Could not load your grades.');
      } finally {
        if (active) setLoading(false);
      }
    }
    load();
    return () => {
      active = false;
    };
  }, []);

  const student = data.student || studentProfile;
  const cards = data.cards || [];

  return (
    <div className="student-shell">
      <header className="portal-topbar">
        <div className="portal-brand">
          <Icon name="cap" size={20} />
          <span>College Grade Portal</span>
        </div>
        <button className="btn btn-sm" onClick={onLogout}>
          <Icon name="logout" size={14} />
          <span>Logout</span>
        </button>
      </header>

      <main className="student-main">
        <div className="student-welcome card">
          <div>
            <h1>Welcome, {student?.full_name || 'Student'}</h1>
            <div className="student-id-row">
              <span className="muted">School ID:</span>
              <span className="badge badge-blue">{student?.school_id || '—'}</span>
              {!loading && cards.length > 0 && (
                <span className="badge badge-gray">
                  {cards.length} {cards.length === 1 ? 'Class' : 'Classes'}
                </span>
              )}
            </div>
          </div>
        </div>

        {error && <div className="alert alert-error">{error}</div>}

        {loading ? (
          <div className="card" style={{ padding: 24 }}>
            Loading your grade cards...
          </div>
        ) : cards.length === 0 ? (
          <div className="card" style={{ padding: 28, textAlign: 'center' }}>
            <h2 style={{ margin: '0 0 6px', fontSize: '1.1rem', color: 'var(--navy-900)' }}>
              No Grades Available Yet
            </h2>
            <p className="muted" style={{ margin: 0 }}>
              Your professor has not published any visible grade sheets for your classes yet.
            </p>
          </div>
        ) : (
          <div className="grade-cards-grid">
            {cards.map((card) => (
              <article key={card.sheet_id} className="card grade-card">
                <div className="grade-card-head">
                  <h2>{card.class_name}</h2>
                  <div className="grade-card-meta">
                    {card.sheet_name} &bull; {card.student_name}
                  </div>
                </div>
                <div className="grade-card-body">
                  {card.fields && card.fields.length > 0 ? (
                    card.fields.map((f, idx) => (
                      <div key={`${f.label}-${idx}`} className="grade-field-row">
                        <span className="grade-field-label">{f.label}</span>
                        <span className="grade-field-value">{f.value || '—'}</span>
                      </div>
                    ))
                  ) : (
                    <div className="muted" style={{ padding: '8px 0' }}>
                      No grade columns are currently visible for this worksheet.
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
