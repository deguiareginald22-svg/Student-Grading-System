import { useState } from 'react';
import {
  buildDefaultVisibility,
  parseWorksheetData,
  readWorkbookFromBuffer,
  sheetToMatrix,
  suggestHeaderRowIndex,
  validateExcelFile,
} from '../lib/excel';
import { supabase } from '../lib/supabase';
import { Icon } from './Icons';

export function ExcelUploadModal({ classId, targetSheet = null, onClose, onImported }) {
  const [file, setFile] = useState(null);
  const [workbook, setWorkbook] = useState(null);
  const [sheetConfigs, setSheetConfigs] = useState({});
  const [selectedNames, setSelectedNames] = useState([]);
  const [activeSheetName, setActiveSheetName] = useState('');
  const [error, setError] = useState('');
  const [importing, setImporting] = useState(false);

  async function handleFileChange(e) {
    const picked = e.target.files?.[0];
    setError('');
    setWorkbook(null);
    setSheetConfigs({});
    setSelectedNames([]);
    setActiveSheetName('');

    const fileErr = validateExcelFile(picked);
    if (fileErr) {
      setError(fileErr);
      return;
    }

    try {
      const buffer = await picked.arrayBuffer();
      const wb = readWorkbookFromBuffer(buffer);
      const configs = {};

      for (const name of wb.SheetNames) {
        const matrix = sheetToMatrix(wb.Sheets[name]);
        const suggestedIdx = suggestHeaderRowIndex(matrix);
        const parsed = parseWorksheetData(matrix, { headerRowIndex: suggestedIdx });
        configs[name] = {
          matrix,
          displayName: targetSheet ? targetSheet.display_name : name,
          headerRowIndex: suggestedIdx,
          firstRowIsData: false,
          schoolIdCol: parsed.schoolIdCol,
          studentNameCol: parsed.studentNameCol,
          parsed,
        };
      }

      setFile(picked);
      setWorkbook(wb);
      setSheetConfigs(configs);
      const initialSelected = [wb.SheetNames[0]];
      setSelectedNames(initialSelected);
      setActiveSheetName(wb.SheetNames[0]);
    } catch (err) {
      setError(err.message || 'Could not read Excel file.');
    }
  }

  function updateSheetConfig(sheetName, patch) {
    setSheetConfigs((prev) => {
      const current = prev[sheetName];
      const next = { ...current, ...patch };
      const parsed = parseWorksheetData(next.matrix, {
        headerRowIndex: next.headerRowIndex,
        firstRowIsData: next.firstRowIsData,
        schoolIdCol: patch.schoolIdCol !== undefined ? patch.schoolIdCol : next.schoolIdCol,
        studentNameCol:
          patch.studentNameCol !== undefined ? patch.studentNameCol : next.studentNameCol,
      });

      // Preserve manual row inclusion toggles only if header row didn't change
      if (
        patch.headerRowIndex === undefined &&
        patch.firstRowIsData === undefined &&
        patch.schoolIdCol === undefined
      ) {
        const prevInclude = new Map(
          current.parsed.rows.map((r) => [r.excelRowNumber, r.include])
        );
        parsed.rows = parsed.rows.map((r) => ({
          ...r,
          include: prevInclude.has(r.excelRowNumber)
            ? prevInclude.get(r.excelRowNumber)
            : r.include,
        }));
      }

      return {
        ...prev,
        [sheetName]: {
          ...next,
          schoolIdCol: parsed.schoolIdCol,
          studentNameCol: parsed.studentNameCol,
          parsed,
        },
      };
    });
  }

  function toggleRowInclude(sheetName, excelRowNumber) {
    setSheetConfigs((prev) => {
      const current = prev[sheetName];
      const updatedRows = current.parsed.rows.map((r) =>
        r.excelRowNumber === excelRowNumber ? { ...r, include: !r.include } : r
      );
      return {
        ...prev,
        [sheetName]: {
          ...current,
          parsed: { ...current.parsed, rows: updatedRows },
        },
      };
    });
  }

  function toggleAllRows(sheetName) {
    setSheetConfigs((prev) => {
      const current = prev[sheetName];
      const rows = current.parsed.rows;
      const allSelected = rows.length > 0 && rows.every((r) => r.include);
      const updatedRows = rows.map((r) => ({ ...r, include: !allSelected }));
      return {
        ...prev,
        [sheetName]: {
          ...current,
          parsed: { ...current.parsed, rows: updatedRows },
        },
      };
    });
  }

  function toggleSheetSelection(name) {
    if (targetSheet) {
      setSelectedNames([name]);
      setActiveSheetName(name);
      return;
    }
    setSelectedNames((prev) => {
      const exists = prev.includes(name);
      const next = exists ? prev.filter((n) => n !== name) : [...prev, name];
      if (!exists) setActiveSheetName(name);
      return next;
    });
  }

  function toggleSelectAllSheets() {
    if (!workbook || targetSheet) return;
    if (selectedNames.length === workbook.SheetNames.length) {
      setSelectedNames([]);
    } else {
      setSelectedNames([...workbook.SheetNames]);
      if (!activeSheetName && workbook.SheetNames.length > 0) {
        setActiveSheetName(workbook.SheetNames[0]);
      }
    }
  }

  function validateBeforeImport() {
    if (selectedNames.length === 0) {
      return 'Select at least one worksheet to import.';
    }
    for (const name of selectedNames) {
      const cfg = sheetConfigs[name];
      const included = cfg.parsed.rows.filter((r) => r.include);
      if (included.length === 0) {
        return `Worksheet "${name}": No rows are selected for import.`;
      }
    }
    return null;
  }

  async function handleConfirmImport() {
    const valErr = validateBeforeImport();
    if (valErr) {
      setError(valErr);
      return;
    }

    if (
      targetSheet &&
      !window.confirm(
        `Replace all existing grade rows in "${targetSheet.display_name}" with data from "${selectedNames[0]}"?`
      )
    ) {
      return;
    }

    setImporting(true);
    setError('');
    try {
      let storagePath = null;
      if (file) {
        const cleanName = file.name.replace(/[^a-zA-Z0-9._-]+/g, '_');
        const path = `${classId}/${Date.now()}_${cleanName}`;
        const { error: upErr } = await supabase.storage
          .from('grade-uploads')
          .upload(path, file, { upsert: false });
        if (!upErr) {
          storagePath = path;
        }
      }

      let lastImportedSheetId = null;
      for (const name of selectedNames) {
        const cfg = sheetConfigs[name];
        const includedRows = cfg.parsed.rows.filter((r) => r.include);
        const visibleColumns = buildDefaultVisibility(
          cfg.parsed.headers,
          cfg.schoolIdCol,
          cfg.studentNameCol
        );

        const payloadRows = includedRows.map((r, idx) => ({
          school_id: r.schoolId,
          full_name: r.fullName || r.schoolId,
          row_number: idx + 1,
          row_data: r.rawCells,
        }));

        const { data: sheetId, error: rpcErr } = await supabase.rpc('import_class_sheet', {
          p_class_id: classId,
          p_sheet_id: targetSheet ? targetSheet.id : null,
          p_original_sheet_name: name,
          p_display_name: (cfg.displayName || name).trim(),
          p_headers: cfg.parsed.headers,
          p_visible_columns: visibleColumns,
          p_school_id_col: cfg.schoolIdCol || '',
          p_student_name_col: cfg.studentNameCol || '',
          p_rows: payloadRows,
          p_filename: file.name,
          p_storage_path: storagePath,
          p_sheet_kind: targetSheet?.sheet_kind || 'imported',
        });
        if (rpcErr) throw rpcErr;

        if (sheetId) {
          const { error: visErr } = await supabase
            .from('class_sheets')
            .update({ visible_columns: visibleColumns, updated_at: new Date().toISOString() })
            .eq('id', sheetId);
          if (visErr) throw visErr;
        }
        lastImportedSheetId = sheetId;
      }

      await onImported(lastImportedSheetId);
      onClose();
    } catch (err) {
      setError(err.message || 'Excel import failed.');
    } finally {
      setImporting(false);
    }
  }

  const activeCfg = activeSheetName ? sheetConfigs[activeSheetName] : null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box modal-box-wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>
            {targetSheet
              ? `Replace Data in "${targetSheet.display_name}"`
              : 'Upload Excel Gradebook'}
          </h2>
          <button className="btn btn-sm" onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {targetSheet && (
          <div className="alert alert-info">
            Replacing <strong>{targetSheet.display_name}</strong> — choose 1 worksheet below. To
            import multiple worksheets as tabs, use <strong>Upload Excel File</strong> at the top
            of the class.
          </div>
        )}

        <div className="field">
          <label htmlFor="excel-file-input">Select Excel File (.xlsx or .xls)</label>
          <input
            id="excel-file-input"
            type="file"
            accept=".xlsx,.xls"
            className="input"
            onChange={handleFileChange}
          />
        </div>

        {workbook && (
          <>
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>
                  {targetSheet
                    ? 'Choose source worksheet to import:'
                    : 'Select worksheets to import:'}
                </span>
                {!targetSheet && workbook.SheetNames.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={toggleSelectAllSheets}
                  >
                    {selectedNames.length === workbook.SheetNames.length
                      ? 'Deselect All'
                      : 'Select All Worksheets'}
                  </button>
                )}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {workbook.SheetNames.map((name) => {
                  const checked = selectedNames.includes(name);
                  const isActive = activeSheetName === name;
                  return (
                    <div
                      key={name}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '5px 10px',
                        borderRadius: 6,
                        border: `1px solid ${isActive ? 'var(--blue-600)' : 'var(--border-strong)'}`,
                        background: isActive ? 'var(--blue-50)' : '#fff',
                      }}
                    >
                      <input
                        type={targetSheet ? 'radio' : 'checkbox'}
                        checked={checked}
                        onChange={() => toggleSheetSelection(name)}
                      />
                      <button
                        type="button"
                        onClick={() => setActiveSheetName(name)}
                        style={{
                          border: 'none',
                          background: 'transparent',
                          cursor: 'pointer',
                          fontWeight: isActive ? 600 : 400,
                          padding: 0,
                        }}
                      >
                        {name}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {activeCfg && (
              <div
                style={{
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: 12,
                  background: '#fafbfd',
                }}
              >
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                    gap: 10,
                    marginBottom: 10,
                  }}
                >
                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Worksheet Display Name</label>
                    <input
                      className="input"
                      value={activeCfg.displayName}
                      onChange={(e) =>
                        updateSheetConfig(activeSheetName, { displayName: e.target.value })
                      }
                    />
                  </div>

                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Header Row</label>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <select
                        className="select"
                        disabled={activeCfg.firstRowIsData}
                        value={activeCfg.headerRowIndex}
                        onChange={(e) =>
                          updateSheetConfig(activeSheetName, {
                            headerRowIndex: Number(e.target.value),
                            firstRowIsData: false,
                          })
                        }
                      >
                        {activeCfg.matrix.slice(0, 15).map((_, idx) => (
                          <option key={idx} value={idx}>
                            Row {idx + 1}
                          </option>
                        ))}
                      </select>
                      <label className="switch-label" style={{ whiteSpace: 'nowrap', fontSize: '0.78rem' }}>
                        <input
                          type="checkbox"
                          checked={activeCfg.firstRowIsData}
                          onChange={(e) =>
                            updateSheetConfig(activeSheetName, {
                              firstRowIsData: e.target.checked,
                            })
                          }
                        />
                        No headers
                      </label>
                    </div>
                  </div>

                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>School ID Column</label>
                    <select
                      className="select"
                      value={activeCfg.schoolIdCol}
                      onChange={(e) =>
                        updateSheetConfig(activeSheetName, { schoolIdCol: e.target.value })
                      }
                    >
                      <option value="">-- None (Reference / Name-matched) --</option>
                      {activeCfg.parsed.headers.map((h) => (
                        <option key={h.key} value={h.key}>
                          {h.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field" style={{ marginBottom: 0 }}>
                    <label>Student Name Column</label>
                    <select
                      className="select"
                      value={activeCfg.studentNameCol}
                      onChange={(e) =>
                        updateSheetConfig(activeSheetName, { studentNameCol: e.target.value })
                      }
                    >
                      <option value="">-- Optional / Select --</option>
                      {activeCfg.parsed.headers.map((h) => (
                        <option key={h.key} value={h.key}>
                          {h.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Validation summary */}
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    marginBottom: 10,
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <span className="badge badge-blue">
                      {activeCfg.parsed.rows.filter((r) => r.include).length} /{' '}
                      {activeCfg.parsed.rows.length} selected rows
                    </span>
                    {activeCfg.parsed.blankRowsSkipped > 0 && (
                      <span className="badge badge-gray">
                        {activeCfg.parsed.blankRowsSkipped} blank row(s) skipped
                      </span>
                    )}
                    {activeCfg.parsed.missingIdCount > 0 && (
                      <span className="badge badge-amber">
                        {activeCfg.parsed.missingIdCount} row(s) without School ID
                      </span>
                    )}
                    {activeCfg.parsed.duplicateIds.length > 0 && (
                      <span className="badge badge-red">
                        Duplicate School IDs: {activeCfg.parsed.duplicateIds.join(', ')}
                      </span>
                    )}
                  </div>
                  {activeCfg.parsed.rows.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => toggleAllRows(activeSheetName)}
                    >
                      {activeCfg.parsed.rows.every((r) => r.include)
                        ? 'Deselect All Rows'
                        : 'Select All Rows'}
                    </button>
                  )}
                </div>

                <div className="sheet-table-wrap" style={{ maxHeight: 280, border: '1px solid var(--border)' }}>
                  <table className="excel-table">
                    <thead>
                      <tr>
                        <th className="excel-row-num">
                          <input
                            type="checkbox"
                            title="Select / Deselect all rows"
                            checked={
                              activeCfg.parsed.rows.length > 0 &&
                              activeCfg.parsed.rows.every((r) => r.include)
                            }
                            onChange={() => toggleAllRows(activeSheetName)}
                          />
                        </th>
                        <th className="excel-row-num">Row</th>
                        <th>Status</th>
                        {activeCfg.parsed.headers.map((h) => (
                          <th key={h.key}>{h.label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {activeCfg.parsed.rows.slice(0, 100).map((row) => (
                        <tr
                          key={row.excelRowNumber}
                          style={{
                            background:
                              row.status !== 'valid' && row.include ? '#fef2f2' : undefined,
                          }}
                        >
                          <td className="excel-row-num">
                            <input
                              type="checkbox"
                              checked={row.include}
                              onChange={() =>
                                toggleRowInclude(activeSheetName, row.excelRowNumber)
                              }
                            />
                          </td>
                          <td className="excel-row-num">{row.excelRowNumber}</td>
                          <td>
                            {row.status === 'valid' ? (
                              <span className="badge badge-green">Valid</span>
                            ) : (
                              <span className="badge badge-red">{row.issue}</span>
                            )}
                          </td>
                          {activeCfg.parsed.headers.map((h) => (
                            <td key={h.key}>{row.rawCells[h.key]}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {activeCfg.parsed.rows.length > 100 && (
                  <div className="muted" style={{ marginTop: 6 }}>
                    Showing first 100 rows in preview ({activeCfg.parsed.rows.length} total non-blank rows).
                  </div>
                )}
              </div>
            )}
          </>
        )}

        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={importing || !workbook}
            onClick={handleConfirmImport}
          >
            {importing
              ? 'Importing...'
              : `Confirm Import (${selectedNames.length} worksheet${selectedNames.length === 1 ? '' : 's'})`}
          </button>
        </div>
      </div>
    </div>
  );
}
