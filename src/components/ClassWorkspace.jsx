import { Suspense, lazy, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { invokeFunction, supabase } from '../lib/supabase';
import { Icon } from './Icons';

const ExcelUploadModal = lazy(() =>
  import('./ExcelUploadModal').then((m) => ({ default: m.ExcelUploadModal }))
);

const CODES_TAB = '__activation_codes__';
const inFlightCodesRequests = new Map();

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
  const [showPopulateModal, setShowPopulateModal] = useState(false);
  const [sourceSheetId, setSourceSheetId] = useState('');
  const [sourceColKeys, setSourceColKeys] = useState([]);
  const [populating, setPopulating] = useState(false);

  const [codesData, setCodesData] = useState([]);
  const [loadingCodes, setLoadingCodes] = useState(false);

  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  async function loadSheets(preferredSheetId = null) {
    if (!classId) return;
    setLoadingSheets(true);
    setError('');
    try {
      let { data, error: fetchErr } = await supabase
        .from('class_sheets')
        .select('*')
        .eq('class_id', classId)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });

      if (fetchErr) throw fetchErr;
      let list = data || [];

      // Ensure the built-in first sheet ("Published Grades") exists for every class
      if (!list.some((s) => s.sheet_kind === 'published')) {
        const { data: createdPub, error: pubErr } = await supabase
          .from('class_sheets')
          .insert({
            class_id: classId,
            original_sheet_name: 'Published Grades',
            display_name: 'Published Grades',
            headers: [],
            visible_columns: {},
            sheet_kind: 'published',
            is_student_display_sheet: true,
            sort_order: -1,
          })
          .select('*')
          .single();

        if (!pubErr && createdPub) {
          list = [createdPub, ...list];
        }
      }

      setSheets(list);

      const pubSheet = list.find((s) => s.sheet_kind === 'published');
      const urlTab = searchParams.get('tab');
      if (urlTab === 'codes') {
        setActiveTab(CODES_TAB);
      } else if (urlTab === 'upload') {
        setUploadTarget(null);
        setActiveTab(pubSheet?.id || list[0]?.id || CODES_TAB);
      } else if (preferredSheetId && list.some((s) => s.id === preferredSheetId)) {
        setActiveTab(preferredSheetId);
      } else if (activeTab && (activeTab === CODES_TAB || list.some((s) => s.id === activeTab))) {
        // keep current
      } else {
        setActiveTab(pubSheet?.id || list[0]?.id || CODES_TAB);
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

  const publishedSheet = sheets.find((s) => s.sheet_kind === 'published') || null;
  const importedSheets = sheets.filter((s) => s.sheet_kind !== 'published');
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

  async function loadActivationCodes(forceFresh = false) {
    if (!classId) return;
    setLoadingCodes(true);
    setError('');
    try {
      let promise = !forceFresh ? inFlightCodesRequests.get(classId) : null;
      if (!promise) {
        promise = invokeFunction(
          'admin-actions',
          { action: 'get_class_activation_codes', classId },
          session.access_token
        ).finally(() => {
          inFlightCodesRequests.delete(classId);
        });
        inFlightCodesRequests.set(classId, promise);
      }
      const res = await promise;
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

  function openPopulateFromSheet() {
    const first = importedSheets[0];
    setSourceSheetId(first?.id || '');
    setSourceColKeys(first ? (first.headers || []).map((h) => h.key) : []);
    setShowPopulateModal(true);
  }

  function handleSourceSheetChange(nextId) {
    setSourceSheetId(nextId);
    const src = importedSheets.find((s) => s.id === nextId);
    setSourceColKeys(src ? (src.headers || []).map((h) => h.key) : []);
  }

  async function handlePopulatePublished(e) {
    e.preventDefault();
    if (!publishedSheet || !sourceSheetId) return;
    const srcSheet = importedSheets.find((s) => s.id === sourceSheetId);
    if (!srcSheet) return;
    if (sourceColKeys.length === 0) {
      setError('Select at least one column to copy into Published Grades.');
      return;
    }

    setPopulating(true);
    setError('');
    try {
      const { data: srcRows, error: srcErr } = await supabase
        .from('grade_rows')
        .select('student_id, row_number, row_data, students(school_id, full_name)')
        .eq('class_sheet_id', srcSheet.id)
        .order('row_number', { ascending: true });
      if (srcErr) throw srcErr;

      const selectedHeaders = (srcSheet.headers || []).filter((h) =>
        sourceColKeys.includes(h.key)
      );
      const { buildDefaultVisibility } = await import('../lib/excel');
      const visibleCols = buildDefaultVisibility(
        selectedHeaders,
        srcSheet.school_id_col,
        srcSheet.student_name_col
      );

      const payloadRows = (srcRows || []).map((r, idx) => {
        const filteredData = {};
        for (const h of selectedHeaders) {
          filteredData[h.key] = r.row_data?.[h.key] ?? '';
        }
        const stu = Array.isArray(r.students) ? r.students[0] : r.students;
        const rawSchoolId =
          stu?.school_id ||
          (srcSheet.school_id_col ? r.row_data?.[srcSheet.school_id_col] : '') ||
          '';
        const rawFullName =
          stu?.full_name ||
          (srcSheet.student_name_col ? r.row_data?.[srcSheet.student_name_col] : '') ||
          '';

        return {
          school_id: String(rawSchoolId).trim(),
          full_name: String(rawFullName).trim(),
          row_number: idx + 1,
          row_data: filteredData,
        };
      });

      await supabase.rpc('import_class_sheet', {
        p_class_id: classId,
        p_sheet_id: publishedSheet.id,
        p_original_sheet_name: srcSheet.display_name,
        p_display_name: publishedSheet.display_name,
        p_headers: selectedHeaders,
        p_visible_columns: visibleCols,
        p_school_id_col: srcSheet.school_id_col || '',
        p_student_name_col: srcSheet.student_name_col || '',
        p_rows: payloadRows,
        p_filename: `Copied from ${srcSheet.display_name}`,
        p_storage_path: null,
        p_sheet_kind: 'published',
      });

      setShowPopulateModal(false);
      setMsg(`Loaded "${srcSheet.display_name}" into Published Grades.`);
      await loadSheets(publishedSheet.id);
    } catch (err) {
      setError(err.message || 'Could not populate Published Grades.');
    } finally {
      setPopulating(false);
    }
  }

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
    if (!window.confirm('Delete this row from this worksheet?')) return;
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
      await loadActivationCodes(true);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleExportCodes() {
    const printable = codesData.filter((r) => Boolean(r.activation_code));
    if (printable.length === 0) {
      setError('There are no pending activation codes to export in this class.');
      return;
    }
    const { exportActivationCodesXlsx } = await import('../lib/excel');
    exportActivationCodesXlsx(currentClass?.name || 'Class', printable);
  }

  if (!currentClass) {
    return (
      <div className="card" style={{ padding: 24 }}>
        Class not found.
      </div>
    );
  }

  const selectedSource = importedSheets.find((s) => s.id === sourceSheetId) || null;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>{currentClass.name}</h1>
          {currentClass.description && <div className="muted">{currentClass.description}</div>}
        </div>
        <div className="toolbar-group class-actions">
          <button className="btn btn-primary class-upload-btn" onClick={() => setUploadTarget(null)}>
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
        {/* Worksheet Tabs: [Published Grades] [Student Activation Codes] | [Uploaded Sheets...] [+] */}
        <div className="sheet-tabs-bar">
          {publishedSheet && (
            <button
              type="button"
              className={`sheet-tab ${activeTab === publishedSheet.id ? 'active' : ''}`}
              onClick={() => {
                setActiveTab(publishedSheet.id);
                setMsg('');
              }}
            >
              <span>{publishedSheet.display_name}</span>
              {publishedSheet.is_student_display_sheet && (
                <span className="badge badge-green" style={{ fontSize: '0.68rem', padding: '1px 6px' }}>
                  Live
                </span>
              )}
            </button>
          )}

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

          {importedSheets.map((s) => (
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
            title="Upload Excel worksheet(s)"
            onClick={() => setUploadTarget(null)}
          >
            <Icon name="plus" size={14} />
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
                  Student list and one-time activation codes for this class. Existing valid codes are preserved.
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
                        No students in this class yet. Upload a worksheet with School IDs to populate students.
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
              Upload an Excel workbook to get started.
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
                {activeSheet.sheet_kind === 'published' ? (
                  <span className="muted" style={{ marginLeft: 8 }}>
                    (Columns &amp; rows shown to students)
                  </span>
                ) : (
                  activeSheet.original_sheet_name !== activeSheet.display_name && (
                    <span className="muted" style={{ marginLeft: 8 }}>
                      (Original: {activeSheet.original_sheet_name})
                    </span>
                  )
                )}
              </div>

              <div className="toolbar-group workspace-controls">
                <label className="switch-label">
                  <input
                    type="checkbox"
                    checked={Boolean(activeSheet.is_student_display_sheet)}
                    onChange={() => handleTogglePublish(activeSheet)}
                  />
                  <span>Publish to Students</span>
                </label>

                {activeSheet.sheet_kind === 'published' && importedSheets.length > 0 && (
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={openPopulateFromSheet}
                  >
                    Copy from Uploaded Sheet
                  </button>
                )}

                {activeSheet.headers?.length > 0 && (
                  <button
                    className="btn btn-sm"
                    onClick={() => setShowVisibility((v) => !v)}
                  >
                    <Icon name="eye" size={14} />
                    <span>Column Visibility</span>
                  </button>
                )}

                <button
                  className="btn btn-sm"
                  onClick={() => setUploadTarget(activeSheet.headers?.length ? activeSheet : null)}
                >
                  <Icon name="upload" size={14} />
                  <span>{activeSheet.headers?.length ? 'Replace This Sheet' : 'Upload Excel File'}</span>
                </button>

                <button
                  className="btn btn-sm"
                  onClick={() => handleRenameSheet(activeSheet)}
                >
                  Rename
                </button>

                {activeSheet.sheet_kind !== 'published' && (
                  <button
                    className="btn btn-sm btn-danger"
                    onClick={() => handleDeleteSheet(activeSheet)}
                  >
                    <Icon name="trash" size={14} />
                  </button>
                )}
              </div>
            </div>

            {showVisibility && activeSheet.headers?.length > 0 && (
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
                      Checked columns appear on student grade cards when this worksheet is published.
                    </div>
                  </div>
                  <div className="toolbar-group">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={async () => {
                        const { buildDefaultVisibility } = await import('../lib/excel');
                        updateVisibleColumns(
                          activeSheet,
                          buildDefaultVisibility(
                            activeSheet.headers,
                            activeSheet.school_id_col,
                            activeSheet.student_name_col
                          )
                        );
                      }}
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
              {!activeSheet.headers || activeSheet.headers.length === 0 ? (
                <div style={{ padding: 32, textAlign: 'center' }}>
                  <p className="muted" style={{ marginBottom: 12 }}>
                    {activeSheet.sheet_kind === 'published'
                      ? 'This Published Grades sheet is empty. Upload an Excel sheet directly or copy columns from any uploaded worksheet.'
                      : 'No columns found in this worksheet.'}
                  </p>
                  <div className="toolbar-group" style={{ justifyContent: 'center' }}>
                    {activeSheet.sheet_kind === 'published' && importedSheets.length > 0 && (
                      <button className="btn btn-primary" onClick={openPopulateFromSheet}>
                        Copy from Uploaded Sheet
                      </button>
                    )}
                    <button className="btn btn-primary" onClick={() => setUploadTarget(null)}>
                      <Icon name="upload" size={15} />
                      <span>Upload Excel File (Multiple Sheets)</span>
                    </button>
                  </div>
                </div>
              ) : (
                <table className="excel-table">
                  <thead>
                    <tr>
                      <th className="excel-row-num">#</th>
                      {activeSheet.headers.map((h) => (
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
                          colSpan={activeSheet.headers.length + 2}
                          style={{ textAlign: 'center', padding: 20 }}
                        >
                          Loading records...
                        </td>
                      </tr>
                    ) : rows.length === 0 ? (
                      <tr>
                        <td
                          colSpan={activeSheet.headers.length + 2}
                          style={{ textAlign: 'center', padding: 20 }}
                        >
                          No rows in this worksheet.
                        </td>
                      </tr>
                    ) : (
                      rows.map((row) => (
                        <tr key={row.id}>
                          <td className="excel-row-num">{row.row_number}</td>
                          {activeSheet.headers.map((h) => (
                            <td key={h.key}>{row.row_data?.[h.key] ?? ''}</td>
                          ))}
                          <td>
                            <button
                              type="button"
                              className="btn btn-sm btn-danger"
                              title="Delete row"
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
              )}
            </div>
          </div>
        )}
      </section>

      {uploadTarget !== undefined && (
        <Suspense fallback={null}>
          <ExcelUploadModal
            classId={classId}
            targetSheet={uploadTarget}
            onClose={() => setUploadTarget(undefined)}
            onImported={(sheetId) => loadSheets(sheetId)}
          />
        </Suspense>
      )}

      {showPopulateModal && (
        <div className="modal-backdrop" onClick={() => setShowPopulateModal(false)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h2>Copy into Published Grades</h2>
              <button className="btn btn-sm" onClick={() => setShowPopulateModal(false)}>
                <Icon name="x" size={14} />
              </button>
            </div>
            <form onSubmit={handlePopulatePublished}>
              <div className="field">
                <label htmlFor="src-sheet-select">Source Worksheet</label>
                <select
                  id="src-sheet-select"
                  className="select"
                  value={sourceSheetId}
                  onChange={(e) => handleSourceSheetChange(e.target.value)}
                >
                  {importedSheets.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.display_name}
                    </option>
                  ))}
                </select>
              </div>

              {selectedSource && (
                <div className="field">
                  <label>Columns to Include</label>
                  <div className="visibility-grid" style={{ maxHeight: 240, overflowY: 'auto' }}>
                    {(selectedSource.headers || []).map((h) => {
                      const checked = sourceColKeys.includes(h.key);
                      return (
                        <label key={h.key} className="vis-item">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() =>
                              setSourceColKeys((prev) =>
                                checked ? prev.filter((k) => k !== h.key) : [...prev, h.key]
                              )
                            }
                          />
                          <span>{h.label}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="modal-foot">
                <button
                  type="button"
                  className="btn"
                  onClick={() => setShowPopulateModal(false)}
                >
                  Cancel
                </button>
                <button className="btn btn-primary" disabled={populating}>
                  {populating ? 'Copying...' : 'Load into Published Grades'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
