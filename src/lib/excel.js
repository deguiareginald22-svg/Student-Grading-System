import * as XLSX from 'xlsx';

const ALLOWED_EXTENSIONS = ['.xlsx', '.xls'];

export function validateExcelFile(file) {
  if (!file) return 'Please select an Excel file.';
  const name = (file.name || '').toLowerCase();
  if (!ALLOWED_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return 'Unsupported file format. Please upload an .xlsx or .xls file.';
  }
  if (file.size === 0) {
    return 'The selected file is empty.';
  }
  return null;
}

export function readWorkbookFromBuffer(buffer) {
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
    throw new Error('No worksheets found in this workbook.');
  }
  return workbook;
}

/**
 * Convert worksheet into a 2D array of trimmed strings using formatted cell values.
 */
export function sheetToMatrix(worksheet) {
  const rows = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: true,
  });
  return rows.map((row) =>
    Array.isArray(row) ? row.map((cell) => String(cell ?? '').trim()) : []
  );
}

/**
 * Suggest the best 0-based header row index (defaults to 0 when Row 1 is a header row).
 */
export function suggestHeaderRowIndex(matrix) {
  if (!matrix || matrix.length === 0) return 0;
  const row0NonEmpty = (matrix[0] || []).filter(Boolean).length;
  const headerKeywords = /^(school\s*id|student\s*id|id\s*num|id\s*no|id|student\s*name|full\s*name|names?|midterm|final|quiz|attendance|grade)/i;

  if (row0NonEmpty >= 2) {
    // Check if row 1 itself contains header keywords, or looks like normal headers
    const hasKeyword = (matrix[0] || []).some((cell) => headerKeywords.test(cell));
    if (hasKeyword || row0NonEmpty >= 3) return 0;
  }

  const limit = Math.min(matrix.length, 15);
  for (let r = 0; r < limit; r++) {
    const nonEmpty = (matrix[r] || []).filter(Boolean);
    if (nonEmpty.length >= 2 && nonEmpty.some((cell) => headerKeywords.test(cell))) {
      return r;
    }
  }
  return 0;
}

/**
 * Auto-detect School ID and Student Name columns from headers + sample rows.
 */
export function detectIdentityColumns(headers, sampleRows) {
  let schoolIdCol = '';
  let studentNameCol = '';

  for (const h of headers) {
    const lbl = h.label.toLowerCase();
    if (
      !schoolIdCol &&
      (/\bschool\s*id\b/.test(lbl) ||
        /\bstudent\s*id\b/.test(lbl) ||
        /\bid\s*(number|no\.?|#)?\b/.test(lbl))
    ) {
      schoolIdCol = h.key;
    }
    if (
      !studentNameCol &&
      (/\bstudent\s*name\b/.test(lbl) ||
        /\bfull\s*name\b/.test(lbl) ||
        /^names?:?$/.test(lbl) ||
        /\bname\b/.test(lbl))
    ) {
      studentNameCol = h.key;
    }
  }

  // Fallback heuristics on sample data if labels are missing or ambiguous
  if ((!schoolIdCol || !studentNameCol) && sampleRows.length > 0) {
    for (const h of headers) {
      if (h.key === schoolIdCol || h.key === studentNameCol) continue;
      const samples = sampleRows
        .slice(0, 8)
        .map((r) => r.rawCells[h.key] || '')
        .filter(Boolean);
      if (samples.length === 0) continue;

      if (!schoolIdCol && samples.every((v) => /^[A-Za-z0-9-]{5,18}$/.test(v) && /\d{4,}/.test(v))) {
        schoolIdCol = h.key;
        continue;
      }
      if (
        !studentNameCol &&
        samples.every((v) => /[A-Za-z]{2,}/.test(v) && /\s|,/.test(v) && !/^\d+$/.test(v))
      ) {
        studentNameCol = h.key;
      }
    }
  }

  return { schoolIdCol, studentNameCol };
}

/**
 * Parse a worksheet given headerRowIndex (0-based) and optional explicit ID/Name columns.
 */
export function parseWorksheetData(
  matrix,
  { headerRowIndex = 0, firstRowIsData = false, schoolIdCol: forcedIdCol, studentNameCol: forcedNameCol } = {}
) {
  if (!matrix || matrix.length === 0) {
    return {
      headers: [],
      rows: [],
      blankRowsSkipped: 0,
      schoolIdCol: '',
      studentNameCol: '',
      duplicateIds: [],
      missingIdCount: 0,
    };
  }

  const startDataIdx = firstRowIsData ? 0 : headerRowIndex + 1;
  const headerSource = firstRowIsData ? [] : matrix[headerRowIndex] || [];
  const maxCols = Math.max(
    headerSource.length,
    ...matrix.slice(startDataIdx).map((r) => r.length),
    0
  );

  // Keep columns that have either a non-empty header or at least one non-empty data cell
  const activeColIndices = [];
  for (let c = 0; c < maxCols; c++) {
    const hVal = headerSource[c] || '';
    const hasData = matrix.slice(startDataIdx).some((r) => Boolean(r[c]));
    if (hVal || hasData) {
      activeColIndices.push(c);
    }
  }

  const headers = activeColIndices.map((c) => {
    const rawLabel = firstRowIsData ? '' : headerSource[c] || '';
    return {
      key: `col_${c}`,
      label: rawLabel || `Column ${XLSX.utils.encode_col(c)}`,
      colIndex: c,
    };
  });

  const rawRows = [];
  let blankRowsSkipped = 0;

  for (let r = startDataIdx; r < matrix.length; r++) {
    const rowArr = matrix[r] || [];
    const hasAnyValue = activeColIndices.some((c) => Boolean(rowArr[c]));
    if (!hasAnyValue) {
      blankRowsSkipped++;
      continue;
    }

    const rawCells = {};
    for (const h of headers) {
      rawCells[h.key] = rowArr[h.colIndex] ?? '';
    }

    rawRows.push({
      excelRowNumber: r + 1,
      rawCells,
    });
  }

  const detected = detectIdentityColumns(headers, rawRows);
  const schoolIdCol =
    forcedIdCol !== undefined && headers.some((h) => h.key === forcedIdCol)
      ? forcedIdCol
      : detected.schoolIdCol;
  const studentNameCol =
    forcedNameCol !== undefined && headers.some((h) => h.key === forcedNameCol)
      ? forcedNameCol
      : detected.studentNameCol;

  // Validate School IDs (missing + duplicates)
  const counts = new Map();
  for (const row of rawRows) {
    const idVal = schoolIdCol ? (row.rawCells[schoolIdCol] || '').trim() : '';
    if (idVal) {
      const norm = idVal.toLowerCase();
      counts.set(norm, (counts.get(norm) || 0) + 1);
    }
  }

  const duplicateIds = [];
  const seenDuplicates = new Set();
  let missingIdCount = 0;

  const rows = rawRows.map((row) => {
    const schoolId = schoolIdCol ? (row.rawCells[schoolIdCol] || '').trim() : '';
    const fullName = studentNameCol ? (row.rawCells[studentNameCol] || '').trim() : '';
    const norm = schoolId.toLowerCase();

    let status = 'valid';
    let issue = '';

    if (schoolIdCol) {
      if (!schoolId) {
        status = 'missing_id';
        issue = 'Missing School ID';
        missingIdCount++;
      } else if ((counts.get(norm) || 0) > 1) {
        status = 'duplicate_id';
        issue = `Duplicate School ID (${schoolId})`;
        if (!seenDuplicates.has(norm)) {
          seenDuplicates.add(norm);
          duplicateIds.push(schoolId);
        }
      }
    }

    return {
      ...row,
      schoolId,
      fullName,
      status,
      issue,
      include: status !== 'missing_id',
    };
  });

  return {
    headers: headers.map(({ key, label }) => ({ key, label })),
    rows,
    blankRowsSkipped,
    schoolIdCol,
    studentNameCol,
    duplicateIds,
    missingIdCount,
  };
}

/**
 * Build default visibility map: School ID & Student Name hidden by default;
 * academic grade columns visible by default.
 */
export function buildDefaultVisibility(headers, schoolIdCol, studentNameCol) {
  const vis = {};
  for (const h of headers) {
    const isIdentity = h.key === schoolIdCol || h.key === studentNameCol;
    const isUnnamedIndex = /^Column [A-Z]+$/i.test(h.label) || /^(#|no\.?)$/i.test(h.label.trim());
    vis[h.key] = !isIdentity && !isUnnamedIndex;
  }
  return vis;
}

/**
 * Export activation codes to a clean, printable 3-column Excel file.
 */
export function exportActivationCodesXlsx(className, rows) {
  const aoa = [
    ['School ID', 'Student Name', 'One-Time Activation Code'],
    ...rows.map((r) => [r.school_id, r.full_name, r.activation_code || '']),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 18 }, { wch: 36 }, { wch: 26 }];

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Activation Codes');

  const safeClass = (className || 'Class').replace(/[^a-zA-Z0-9_-]+/g, '_');
  XLSX.writeFile(wb, `${safeClass}_Activation_Codes.xlsx`);
}
