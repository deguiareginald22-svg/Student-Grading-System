import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import {
  buildDefaultVisibility,
  parseWorksheetData,
  readWorkbookFromBuffer,
  sheetToMatrix,
  suggestHeaderRowIndex,
  validateExcelFile,
} from '../src/lib/excel';
import {
  formatQuizFields,
  summarizeAttendanceFields,
} from '../src/lib/gradeFormat';
import {
  sanitizeStudentAuthError,
  schoolIdToInternalEmail,
} from '../src/lib/supabase';

describe('Excel parser and validator', () => {
  it('validates file extensions and non-empty files', () => {
    expect(validateExcelFile({ name: 'grades.xlsx', size: 100 })).toBeNull();
    expect(validateExcelFile({ name: 'grades.xls', size: 100 })).toBeNull();
    expect(validateExcelFile({ name: 'grades.csv', size: 100 })).toMatch(/Unsupported/);
    expect(validateExcelFile({ name: 'grades.xlsx', size: 0 })).toMatch(/empty/);
  });

  it('parses standard Row-1 header spreadsheet and hides School ID & Student Name by default', () => {
    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['School ID', 'Student Name', 'Preliminary', 'Midterm', 'Final', 'Average'],
      ['20240123', 'Juan Dela Cruz', 85, 88, 92, 88],
      ['', '', '', '', '', ''], // blank row
      ['20240124', 'Maria Santos', 90, 91, 94, 92],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'BSCS 1A');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });

    const parsedWb = readWorkbookFromBuffer(buf);
    const matrix = sheetToMatrix(parsedWb.Sheets['BSCS 1A']);
    const result = parseWorksheetData(matrix, { headerRowIndex: 0 });

    expect(result.headers.map((h) => h.label)).toEqual([
      'School ID',
      'Student Name',
      'Preliminary',
      'Midterm',
      'Final',
      'Average',
    ]);
    expect(result.blankRowsSkipped).toBe(1);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].schoolId).toBe('20240123');
    expect(result.rows[0].fullName).toBe('Juan Dela Cruz');
    expect(result.missingIdCount).toBe(0);
    expect(result.duplicateIds).toEqual([]);

    const vis = buildDefaultVisibility(
      result.headers,
      result.schoolIdCol,
      result.studentNameCol
    );
    expect(vis[result.schoolIdCol]).toBe(false);
    expect(vis[result.studentNameCol]).toBe(false);
    expect(vis[result.headers[2].key]).toBe(true);
    expect(vis[result.headers[5].key]).toBe(true);
  });

  it('detects missing and duplicate School IDs without silently discarding them', () => {
    const matrix = [
      ['School ID', 'Student Name', 'Laboratory', 'Final Grade'],
      ['20240123', 'Juan Dela Cruz', '90', '91'],
      ['20240123', 'Duplicate Student', '80', '82'],
      ['', 'Missing ID Student', '85', '86'],
    ];
    const result = parseWorksheetData(matrix, { headerRowIndex: 0 });
    expect(result.rows).toHaveLength(3);
    expect(result.duplicateIds).toEqual(['20240123']);
    expect(result.missingIdCount).toBe(1);
    expect(result.rows[0].status).toBe('duplicate_id');
    expect(result.rows[1].status).toBe('duplicate_id');
    expect(result.rows[2].status).toBe('missing_id');
    expect(result.rows[2].include).toBe(false);
  });

  it('parses the real sample workbook Math 22P_ 1st sem 2026-27.xlsx', () => {
    const samplePath = path.resolve(
      process.cwd(),
      'designinspire',
      'Math 22P_ 1st sem 2026-27.xlsx'
    );
    const buffer = fs.readFileSync(samplePath);
    const wb = readWorkbookFromBuffer(buffer);
    expect(wb.SheetNames).toContain('Comp');
    expect(wb.SheetNames).toContain('Rating Sheet');

    const compMatrix = sheetToMatrix(wb.Sheets['Comp']);
    const compResult = parseWorksheetData(compMatrix, { headerRowIndex: 0 });
    expect(compResult.headers.map((h) => h.label)).toContain('ID number');
    expect(compResult.headers.map((h) => h.label)).toContain('Name');
    expect(compResult.headers.map((h) => h.label)).toContain('Final Grade');
    // Row 2 in Comp is weights (15.00, 25.00...) with missing ID -> flagged, not discarded
    expect(compResult.missingIdCount).toBeGreaterThanOrEqual(1);
    const validStudents = compResult.rows.filter((r) => r.status === 'valid');
    expect(validStudents.length).toBe(40);
    expect(validStudents[0].schoolId).toBe('80041060');

    // Rating Sheet has school title banners at top; suggestHeaderRowIndex should find Row 8 (index 7)
    const ratingMatrix = sheetToMatrix(wb.Sheets['Rating Sheet']);
    expect(suggestHeaderRowIndex(ratingMatrix)).toBe(7);

    // Reference sheet "table" has no School ID column; all rows should still be importable
    const tableMatrix = sheetToMatrix(wb.Sheets['table']);
    const tableResult = parseWorksheetData(tableMatrix, {
      headerRowIndex: 0,
      firstRowIsData: true,
    });
    expect(tableResult.schoolIdCol).toBe('');
    expect(tableResult.rows.length).toBeGreaterThan(20);
    expect(tableResult.rows.every((r) => r.include && r.status === 'valid')).toBe(true);
  });
});

describe('Internal student identifier mapping', () => {
  it('maps School IDs deterministically and case-insensitively without exposing email semantics', () => {
    const a = schoolIdToInternalEmail(' 2024-AB12 ');
    const b = schoolIdToInternalEmail('2024-ab12');
    const c = schoolIdToInternalEmail('2024-AB13');

    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toMatch(/^s\.[0-9a-f]+@student\.gradeportal\.example$/);

    expect(sanitizeStudentAuthError('Invalid login credentials')).toBe(
      'Invalid School ID or password.'
    );
    expect(sanitizeStudentAuthError('Email not confirmed')).toBe(
      'Invalid School ID or password.'
    );
  });
});

describe('Quiz and Attendance accordion formatters', () => {
  it('pairs Quiz raw score columns with their next percentage column', () => {
    const formatted = formatQuizFields([
      { label: 'Q1', value: '39' },
      { label: 'Column E', value: '98.75' },
      { label: 'Q2', value: '13' },
      { label: 'Column H', value: '82.50' },
      { label: 'Total', value: '55' },
      { label: 'Column Q', value: '89.29' },
    ]);

    expect(formatted).toEqual([
      { label: 'Q1', value: '39', pct: '98.75%' },
      { label: 'Q2', value: '13', pct: '82.50%' },
      { label: 'Total', value: '55', pct: '89.29%' },
    ]);
  });

  it('summarizes Attendance by Month header and days attended using real workbook sheets', () => {
    const samplePath = path.resolve(
      process.cwd(),
      'designinspire',
      'Math 22P_ 1st sem 2026-27.xlsx'
    );
    const wb = readWorkbookFromBuffer(fs.readFileSync(samplePath));
    const attMatrix = sheetToMatrix(wb.Sheets['Attendance']);
    const attParsed = parseWorksheetData(attMatrix, { headerRowIndex: 0 });
    const vis = buildDefaultVisibility(
      attParsed.headers,
      attParsed.schoolIdCol,
      attParsed.studentNameCol
    );

    // Second student (ALFANTE, JULIE ANN BASTASA) has 1 FALSE in July, all TRUE in Aug/Sep
    const alfante = attParsed.rows.find((r) => r.schoolId === '80117590');
    const visibleFields = attParsed.headers
      .filter((h) => vis[h.key])
      .map((h) => ({ label: h.label, value: alfante.rawCells[h.key] }));

    const summary = summarizeAttendanceFields(visibleFields);
    expect(summary.rows).toEqual([
      { label: 'July', attended: 7, days: 8, value: '7 / 8 days' },
      { label: 'August', attended: 8, days: 8, value: '8 / 8 days' },
      { label: 'September', attended: 1, days: 1, value: '1 / 1 day' },
    ]);
    expect(summary.summary).toBe('16 / 17 days');
  });

  it('counts blank day cells inside a month span up to the next month header', () => {
    const summary = summarizeAttendanceFields([
      { label: 'July', value: 'TRUE' },
      { label: 'Column E', value: '' },
      { label: 'Column F', value: 'TRUE' },
      { label: 'August', value: 'TRUE' },
      { label: 'Column H', value: 'FALSE' },
    ]);
    expect(summary.rows).toEqual([
      { label: 'July', attended: 2, days: 3, value: '2 / 3 days' },
      { label: 'August', attended: 1, days: 2, value: '1 / 2 days' },
    ]);
    expect(summary.summary).toBe('3 / 5 days');
  });
});
