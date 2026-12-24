import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { buildDefaultVisibility, exportActivationCodesXlsx } from '../lib/excel';
import { invokeFunction, supabase } from '../lib/supabase';
import { ExcelUploadModal } from './ExcelUploadModal';
import { Icon } from './Icons';

const CODES_TAB = '__activation_codes__';

const STATUS_BADGE = {
  active: { label: 'Activated', cls: 'badge-green' },
  not_activated: { label: 'Pending Activation', cls: 'badge-gray' },
  pending_reactivation: { label: 'Pending Reactivation', cls: 'badge-amber' },
  deactivated: { label: 'Deactivated', cls: 'badge-red' },
};

export function ClassWorkspace({ classes, refreshClasses, session }) {
  const { classId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const currentClass = classes.find((c) => c.id === classId);
  const [sheets, setSheets] = useState([]);
  const [activeTab, setActiveTab] = useState('');
  const [rows, setRows] = useState([]);
  const [loadingSheets, setLoadingSheets] = useState(true);
  const [loadingRows, setLoadingRows] = useState(false);

  const [showVisibility, setShowVisibility] = useState(false);
  const [uploadTarget, setUploadTarget] = useState(undefined); // undefined=closed, null=new, sheetObj=replace

  const [codesData, setCodesData] = useState([]);
  const [loadingCodes, setLoadingCodes] = useState(false);

  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  async function loadSheets(preferredSheetId = null) {
    if (!classId) return;
    setLoadingSheets(true);
    setError('');
    try {
      const { data, error: fetchErr } = await supabase
        .from('class_sheets')
        .select('*')
        .eq('class_id', classId)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });

      if (fetchErr) throw fetchErr;
      const list = data || [];
      setSheets(list);

      const urlTab = searchParams.get('tab');
      if (urlTab === 'codes') {
        setActiveTab(CODES_TAB);
      } else if (urlTab === 'upload') {
        setUploadTarget(null);
        setActiveTab(list[0]?.id || CODES_TAB);
      } else if (preferredSheetId && list.some((s) => s.id === preferredSheetId)) {
        setActiveTab(preferredSheetId);
      } else if (activeTab && (activeTab === CODES_TAB || list.some((s) => s.id === activeTab))) {
        // keep current
      } else {
        setActiveTab(list[0]?.id || CODES_TAB);
      }
      if (urlTab) setSearchParams({}, { replace: true });
    } catch (err) {
      setError(err.message || 'Could not load class worksheets.');
    } finally {
      setLoadingSheets(false);
    }
  }

  useEffect(() => {
    setActiveTab('');
    setRows([]);
    setCodesData([]);
    setShowVisibility(false);
    loadSheets();
  }, [classId]);

  const activeSheet = sheets.find((s) => s.id === activeTab) || null;

  useEffect(() => {
    let mounted = true;
    async function loadGradeRows() {
      if (!activeSheet) {
        setRows([]);
        return;
      }
      setLoadingRows(true);
      const { data, error: rowErr } = await supabase
        .from('grade_rows')
        .select('id, student_id, row_number, row_data')
        .eq('class_sheet_id', activeSheet.id)
        .order('row_number', { ascending: true });

      if (mounted) {
        if (rowErr) setError(rowErr.message);
        setRows(data || []);
        setLoadingRows(false);
      }
    }
    loadGradeRows();
    return () => {
      mounted = false;
    };
  }, [activeSheet?.id]);

  async function loadActivationCodes() {
    if (!classId) return;
    setLoadingCodes(true);
    setError('');
    try {
      const res = await invokeFunction(
        'admin-actions',
        { action: 'get_class_activation_codes', classId },
        session.access_token
      );
      setCodesData(res.rows || []);
    } catch (err) {
      setError(err.message || 'Could not load activation codes.');
    } finally {
      setLoadingCodes(false);
    }
  }

  useEffect(() => {
    if (activeTab === CODES_TAB && classId) {
      loadActivationCodes();
    }
  }, [activeTab, classId]);

  async function handleRenameClass() {
    if (!currentClass) return;
    const next = window.prompt('Rename class:', currentClass.name);
    if (!next || !next.trim() || next.trim() === currentClass.name) return;
    const { error: err } = await supabase
      .from('classes')
      .update({ name: next.trim(), updated_at: new Date().toISOString() })
      .eq('id', currentClass.id);
    if (err) return setError(err.message);
    await refreshClasses();
  }

  async function handleArchiveClass() {
    if (!currentClass) return;
    if (
      !window.confirm(
        `Archive "${currentClass.name}"? Students will no longer see its grade cards, and you can restore it later from Settings.`
      )
    ) {
      return;
    }
    const { error: err } = await supabase
      .from('classes')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', currentClass.id);
    if (err) return setError(err.message);
    await refreshClasses();
    navigate('/admin');
  }

  async function handleDeleteClass() {
    if (!currentClass) return;
    if (
      !window.confirm(
        `Permanently delete "${currentClass.name}" and all its worksheets and grade records? Global student accounts will NOT be deleted.`
      )
    ) {
      return;
    }
    const { error: err } = await supabase.from('classes').delete().eq('id', currentClass.id);
    if (err) return setError(err.message);
    await refreshClasses();
    navigate('/admin');
  }

  async function handleRenameSheet(sheet) {
    const next = window.prompt('Rename worksheet display name:', sheet.display_name);
    if (!next || !next.trim() || next.trim() === sheet.display_name) return;
    const { error: err } = await supabase
      .from('class_sheets')
      .update({ display_name: next.trim(), updated_at: new Date().toISOString() })
      .eq('id', sheet.id);
    if (err) return setError(err.message);
    setSheets((prev) =>
      prev.map((s) => (s.id === sheet.id ? { ...s, display_name: next.trim() } : s))
    );
  }

  async function handleDeleteSheet(sheet) {
    if (
      !window.confirm(
        `Delete worksheet "${sheet.display_name}" and its grade rows? Student accounts will remain intact.`
      )
    ) {
      return;
    }
    const { error: err } = await supabase.from('class_sheets').delete().eq('id', sheet.id);
    if (err) return setError(err.message);
    await loadSheets();
  }

  async function handleTogglePublish(sheet) {
    const next = !sheet.is_student_display_sheet;
    const { error: err } = await supabase
      .from('class_sheets')
      .update({ is_student_display_sheet: next, updated_at: new Date().toISOString() })
      .eq('id', sheet.id);
    if (err) return setError(err.message);
    setSheets((prev) =>
      prev.map((s) => (s.id === sheet.id ? { ...s, is_student_display_sheet: next } : s))
    );
    setMsg(
      next
        ? `"${sheet.display_name}" is now visible on student grade cards.`
        : `"${sheet.display_name}" is now hidden from students.`
    );
  }

  async function updateVisibleColumns(sheet, nextVisible) {
    setSheets((prev) =>
      prev.map((s) => (s.id === sheet.id ? { ...s, visible_columns: nextVisible } : s))
    );
    const { error: err } = await supabase
      .from('class_sheets')
      .update({ visible_columns: nextVisible, updated_at: new Date().toISOString() })
      .eq('id', sheet.id);
    if (err) setError(err.message);
  }

  async function handleDeleteRow(row) {
    if (!window.confirm('Delete this student grade record from this worksheet?')) return;
    const { error: err } = await supabase.from('grade_rows').delete().eq('id', row.id);
    if (err) return setError(err.message);
    setRows((prev) => prev.filter((r) => r.id !== row.id));
  }

  async function handleGenerateRecovery(studentRow) {
    const isActive = studentRow.status === 'active' || studentRow.status === 'pending_reactivation';
    if (
      isActive &&
      !window.confirm(
        `Generate a new recovery activation code for ${studentRow.full_name} (${studentRow.school_id})? Existing sessions will be revoked.`
      )
    ) {
      return;
    }
    try {
      await invokeFunction(
        'admin-actions',
        { action: 'generate_code', studentId: studentRow.student_id },
        session.access_token
      );
      await loadActivationCodes();
    } catch (err) {
      setError(err.message);
    }
  }

  function handleExportCodes() {
    const printable = codesData.filter((r) => Boolean(r.activation_code));
    if (printable.length === 0) {
      setError('There are no pending activation codes to export in this class.');
      return;
    }
    exportActivationCodesXlsx(currentClass?.name || 'Class', printable);
  }

  if (!currentClass) {
    return (
      <div className="card" style={{ padding: 24 }}>
        Class not found.
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>{currentClass.name}</h1>
          {currentClass.description && <div className="muted">{currentClass.description}</div>}
        </div>
        <div className="toolbar-group">
          <button className="btn btn-primary" onClick={() => setUploadTarget(null)}>
            <Icon name="upload" size={15} />
            <span>Upload Excel File</span>
          </button>
          <button className="btn btn-sm" onClick={handleRenameClass}>
            Rename
          </button>
          <button className="btn btn-sm" onClick={handleArchiveClass}>
            Archive
          </button>
          <button className="btn btn-sm btn-danger" onClick={handleDeleteClass}>
            Delete Class
          </button>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {msg && <div className="alert alert-success">{msg}</div>}

      <section className="card" style={{ overflow: 'hidden' }}>
        {/* Worksheet Tabs */}
        <div className="sheet-tabs-bar">
          {sheets.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`sheet-tab ${activeTab === s.id ? 'active' : ''}`}
              onClick={() => {
                setActiveTab(s.id);
                setMsg('');
              }}
            >
              <span>{s.display_name}</span>
              {s.is_student_display_sheet && (
                <span className="badge badge-green" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>
                  Live
                </span>
              )}
            </button>
          ))}

          <button
            type="button"
            className="sheet-tab"
            title="Add worksheet from Excel"
            onClick={() => setUploadTarget(null)}
          >
            <Icon name="plus" size={14} />
          </button>

          <button
            type="button"
            className={`sheet-tab sheet-tab-special ${activeTab === CODES_TAB ? 'active' : ''}`}
            onClick={() => {
              setActiveTab(CODES_TAB);
              setMsg('');
            }}
          >
            <Icon name="key" size={14} />
            <span>Student Activation Codes</span>
          </button>
        </div>

        {/* Active Worksheet Content */}
        {loadingSheets ? (
          <div style={{ padding: 24 }}>Loading worksheets...</div>
        ) : activeTab === CODES_TAB ? (
          <div>
            <div className="workspace-toolbar">
              <div>
                <strong>Student Activation Codes</strong>
                <div className="muted">
                  Distribute these single-use codes to unregistered students. Existing valid codes are preserved.
                </div>
              </div>
              <button
                className="btn btn-success"
                disabled={loadingCodes || codesData.every((c) => !c.activation_code)}
                onClick={handleExportCodes}
              >
                <Icon name="download" size={15} />
                <span>Export Activation Codes</span>
              </button>
            </div>

            <div className="sheet-table-wrap">
              <table className="excel-table">
                <thead>
                  <tr>
                    <th className="excel-row-num">#</th>
                    <th>School ID</th>
                    <th>Student Name</th>
                    <th>Status</th>
                    <th>One-Time Activation Code</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {loadingCodes ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', padding: 20 }}>
                        Loading activation codes...
                      </td>
                    </tr>
                  ) : codesData.length === 0 ? (
                    <tr>
                      <td colSpan={6} style={{ textAlign: 'center', padding: 20 }}>
                        No students in this class yet. Upload an Excel worksheet to populate students.
                      </td>
                    </tr>
                  ) : (
                    codesData.map((row, idx) => {
                      const badge = STATUS_BADGE[row.status] || STATUS_BADGE.not_activated;
                      return (
                        <tr key={row.student_id}>
                          <td className="excel-row-num">{idx + 1}</td>
                          <td>{row.school_id}</td>
                          <td>{row.full_name}</td>
                          <td>
                            <span className={`badge ${badge.cls}`}>{badge.label}</span>
                          </td>
                          <td>
                            {row.activation_code ? (
                              <span className="code-pill">{row.activation_code}</span>
                            ) : (
                              <span className="muted">
                                {row.status === 'active' ? 'Already activated' : '—'}
                              </span>
                            )}
                          </td>
                          <td>
                            <button
                              className="btn btn-sm"
                              onClick={() => handleGenerateRecovery(row)}
                            >
                              {row.status === 'active' || row.status === 'pending_reactivation'
                                ? 'Recovery Code'
                                : 'Regenerate'}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : !activeSheet ? (
          <div style={{ padding: 32, textAlign: 'center' }}>
            <p className="muted" style={{ marginBottom: 12 }}>
              This class has no worksheets yet. Upload an Excel workbook to get started.
            </p>
            <button className="btn btn-primary" onClick={() => setUploadTarget(null)}>
              <Icon name="upload" size={15} />
              <span>Upload Excel File</span>
            </button>
          </div>
        ) : (
          <div>
            <div className="workspace-toolbar">
              <div>
                <strong>{activeSheet.display_name}</strong>
                {activeSheet.original_sheet_name !== activeSheet.display_name && (
                  <span className="muted" style={{ marginLeft: 8 }}>
                    (Original: {activeSheet.original_sheet_name})
                  </span>
                )}
              </div>

              <div className="toolbar-group">
                <label className="switch-label">
                  <input
                    type="checkbox"
                    checked={Boolean(activeSheet.is_student_display_sheet)}
                    onChange={() => handleTogglePublish(activeSheet)}
                  />
                  <span>Show Worksheet to Students</span>
                </label>

                <button
                  className="btn btn-sm"
                  onClick={() => setShowVisibility((v) => !v)}
                >
                  <Icon name="eye" size={14} />
                  <span>Column Visibility</span>
                </button>

                <button
                  className="btn btn-sm"
                  onClick={() => setUploadTarget(activeSheet)}
                >
                  <Icon name="upload" size={14} />
                  <span>Replace Data</span>
                </button>

                <button
                  className="btn btn-sm"
                  onClick={() => handleRenameSheet(activeSheet)}
                >
                  Rename
                </button>

                <button
                  className="btn btn-sm btn-danger"
                  onClick={() => handleDeleteSheet(activeSheet)}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </div>

            {showVisibility && (
              <div className="visibility-panel">
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div>
                    <strong style={{ fontSize: '0.9rem' }}>
                      Student Grade Visibility Settings
                    </strong>
                    <div className="muted">
                      Checked columns appear on student grade cards when this worksheet is enabled.
                    </div>
                  </div>
                  <div className="toolbar-group">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        updateVisibleColumns(
                          activeSheet,
                          buildDefaultVisibility(
                            activeSheet.headers,
                            activeSheet.school_id_col,
                            activeSheet.student_name_col
                          )
                        )
                      }
                    >
                      Show Grade Columns
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        const none = {};
                        for (const h of activeSheet.headers) none[h.key] = false;
                        updateVisibleColumns(activeSheet, none);
                      }}
                    >
                      Hide All
                    </button>
                  </div>
                </div>

                <div className="visibility-grid">
                  {(activeSheet.headers || []).map((h) => {
                    const checked = Boolean(activeSheet.visible_columns?.[h.key]);
                    return (
                      <label key={h.key} className="vis-item">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            updateVisibleColumns(activeSheet, {
                              ...(activeSheet.visible_columns || {}),
                              [h.key]: !checked,
                            })
                          }
                        />
                        <span>{h.label}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="sheet-table-wrap">
              <table className="excel-table">
                <thead>
                  <tr>
                    <th className="excel-row-num">#</th>
                    {(activeSheet.headers || []).map((h) => (
                      <th key={h.key}>
                        {h.label}
                        {activeSheet.visible_columns?.[h.key] && (
                          <span
                            title="Visible to students"
                            style={{ color: 'var(--blue-600)', marginLeft: 4 }}
                          >
                            &bull;
                          </span>
                        )}
                      </th>
                    ))}
                    <th style={{ width: 60 }}>Row</th>
                  </tr>
                </thead>
                <tbody>
                  {loadingRows ? (
                    <tr>
                      <td
                        colSpan={(activeSheet.headers?.length || 0) + 2}
                        style={{ textAlign: 'center', padding: 20 }}
                      >
                        Loading records...
                      </td>
                    </tr>
                  ) : rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={(activeSheet.headers?.length || 0) + 2}
                        style={{ textAlign: 'center', padding: 20 }}
                      >
                        No grade rows in this worksheet.
                      </td>
                    </tr>
                  ) : (
                    rows.map((row) => (
                      <tr key={row.id}>
                        <td className="excel-row-num">{row.row_number}</td>
                        {(activeSheet.headers || []).map((h) => (
                          <td key={h.key}>{row.row_data?.[h.key] ?? ''}</td>
                        ))}
                        <td>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            title="Delete grade record"
                            onClick={() => handleDeleteRow(row)}
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {uploadTarget !== undefined && (
        <ExcelUploadModal
          classId={classId}
          targetSheet={uploadTarget}
          onClose={() => setUploadTarget(undefined)}
          onImported={(sheetId) => loadSheets(sheetId)}
        />
      )}
    </div>
  );
}
