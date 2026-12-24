import { useEffect, useState } from 'react';
import { formatQuizFields, summarizeAttendanceFields } from '../lib/gradeFormat';
import { supabase } from '../lib/supabase';
import { Icon } from './Icons';

function findQuizSummary(formattedRows) {
  if (!formattedRows || formattedRows.length === 0) return '';
  const patterns = [/\btotal\b/i, /\baverage\b|\bavg\b/i, /\bscore\b|\bgrade\b/i];
  for (const rx of patterns) {
    const match = formattedRows.find(
      (r) => rx.test(r.label) && (r.value !== '' || r.pct !== '')
    );
    if (match) {
      const scorePart = match.value || '—';
      const pctPart = match.pct ? ` (${match.pct})` : '';
      return `${match.label}: ${scorePart}${pctPart}`;
    }
  }
  return '';
}

function resolveSheetKind(card) {
  if (card.sheet_kind === 'quizzes' || card.sheet_kind === 'attendance' || card.sheet_kind === 'published') {
    return card.sheet_kind;
  }
  const name = card.sheet_name || '';
  if (/quiz/i.test(name)) return 'quizzes';
  if (/attendance/i.test(name)) return 'attendance';
  return 'published';
}

function groupCardsByClass(cards) {
  const byClass = new Map();
  for (const card of cards) {
    const key = card.class_id || card.sheet_id;
    if (!byClass.has(key)) {
      byClass.set(key, {
        class_id: card.class_id,
        class_name: card.class_name,
        student_name: card.student_name,
        mainSheets: [],
        quizzesSheet: null,
        attendanceSheet: null,
      });
    }
    const group = byClass.get(key);
    const kind = resolveSheetKind(card);
    if (kind === 'quizzes') {
      if (!group.quizzesSheet || card.sheet_kind === 'quizzes') {
        group.quizzesSheet = card;
      }
    } else if (kind === 'attendance') {
      if (!group.attendanceSheet || card.sheet_kind === 'attendance') {
        group.attendanceSheet = card;
      }
    } else {
      group.mainSheets.push(card);
    }
  }
  return Array.from(byClass.values());
}

function SheetAccordion({ title, sheet, kind }) {
  const [open, setOpen] = useState(false);
  const rawFields = sheet?.fields || [];

  let rows = [];
  let summaryText = '';

  if (kind === 'quizzes') {
    rows = formatQuizFields(rawFields);
    summaryText = findQuizSummary(rows);
  } else if (kind === 'attendance') {
    const att = summarizeAttendanceFields(rawFields);
    rows = att.rows;
    summaryText = att.summary;
  } else {
    rows = rawFields.map((f) => ({ label: f.label, value: f.value, pct: '' }));
  }

  const hasPercentages = kind === 'quizzes' && rows.some((r) => Boolean(r.pct));

  return (
    <div className="grade-accordion">
      <button
        type="button"
        className="grade-accordion-trigger"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <div className="grade-accordion-title">
          <span>{title}</span>
          <span className="muted" style={{ fontSize: '0.78rem' }}>
            ({rows.length}{' '}
            {kind === 'attendance'
              ? rows.length === 1
                ? 'month'
                : 'months'
              : rows.length === 1
                ? 'item'
                : 'items'}
            )
          </span>
        </div>
        <div className="grade-accordion-right">
          {summaryText && <span className="badge badge-blue">{summaryText}</span>}
          <span className={`accordion-chevron ${open ? 'open' : ''}`} aria-hidden="true">
            &#9662;
          </span>
        </div>
      </button>

      {open && (
        <div className="grade-accordion-panel">
          {rows.length === 0 ? (
            <div className="muted" style={{ padding: '6px 0' }}>
              No columns are currently visible.
            </div>
          ) : kind === 'quizzes' && hasPercentages ? (
            <div className="quiz-breakdown">
              <div className="quiz-breakdown-head">
                <span>Quiz</span>
                <span>Score</span>
                <span>Percentage</span>
              </div>
              {rows.map((r, idx) => (
                <div
                  key={`${r.label}-${idx}`}
                  className={`quiz-breakdown-row ${/\btotal\b/i.test(r.label) ? 'is-total' : ''}`}
                >
                  <span className="grade-field-label">{r.label}</span>
                  <span className="grade-field-value">{r.value || '—'}</span>
                  <span className="grade-field-value">{r.pct || '—'}</span>
                </div>
              ))}
            </div>
          ) : (
            rows.map((r, idx) => (
              <div key={`${r.label}-${idx}`} className="grade-field-row">
                <span className="grade-field-label">{r.label}</span>
                <span className="grade-field-value">
                  {r.value || '—'}
                  {r.pct ? (
                    <span className="muted" style={{ marginLeft: 6, fontWeight: 500 }}>
                      ({r.pct})
                    </span>
                  ) : null}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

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
  const classGroups = groupCardsByClass(data.cards || []);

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
              {!loading && classGroups.length > 0 && (
                <span className="badge badge-gray">
                  {classGroups.length} {classGroups.length === 1 ? 'Class' : 'Classes'}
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
        ) : classGroups.length === 0 ? (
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
            {classGroups.map((group) => {
              const hasVisibleMain = group.mainSheets.some(
                (s) => s.fields && s.fields.length > 0
              );
              const hasAccordions = Boolean(group.quizzesSheet || group.attendanceSheet);

              return (
                <article key={group.class_id} className="card grade-card">
                  <div className="grade-card-head">
                    <h2>{group.class_name}</h2>
                    <div className="grade-card-meta">
                      {group.mainSheets[0]?.sheet_name || 'Student Record'} &bull;{' '}
                      {group.student_name}
                    </div>
                  </div>
                  <div className="grade-card-body">
                    {group.mainSheets.map((sheet, sIdx) => {
                      const fields = sheet.fields || [];
                      if (fields.length === 0 && hasAccordions && !hasVisibleMain) {
                        return null;
                      }
                      return (
                        <div key={sheet.sheet_id}>
                          {sIdx > 0 && (
                            <div className="grade-subsheet-title">{sheet.sheet_name}</div>
                          )}
                          {fields.length > 0 ? (
                            fields.map((f, idx) => (
                              <div key={`${f.label}-${idx}`} className="grade-field-row">
                                <span className="grade-field-label">{f.label}</span>
                                <span className="grade-field-value">{f.value || '—'}</span>
                              </div>
                            ))
                          ) : (
                            <div className="muted" style={{ padding: '8px 0' }}>
                              No grade columns are currently visible for {sheet.sheet_name}.
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {group.quizzesSheet && (
                      <SheetAccordion
                        title={group.quizzesSheet.sheet_name || 'Quizzes'}
                        sheet={group.quizzesSheet}
                        kind="quizzes"
                      />
                    )}

                    {group.attendanceSheet && (
                      <SheetAccordion
                        title={group.attendanceSheet.sheet_name || 'Attendance'}
                        sheet={group.attendanceSheet}
                        kind="attendance"
                      />
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
