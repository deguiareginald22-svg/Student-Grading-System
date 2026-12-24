const UNNAMED_COL_RX = /^Column [A-Z]+$/i;
const PCT_HEADER_RX = /^(%|pct|percent|percentage)$/i;
const PRESENT_RX = /^(true|t|1|p|present|yes|y|✓|✔)$/i;
const ABSENT_RX = /^(false|f|0|a|absent|no|n|x)$/i;

export function isUnnamedColumnLabel(label) {
  return UNNAMED_COL_RX.test(String(label || '').trim());
}

export function isPercentageHeader(label) {
  const s = String(label || '').trim();
  return isUnnamedColumnLabel(s) || PCT_HEADER_RX.test(s);
}

export function isAttendanceMark(value) {
  const s = String(value ?? '').trim();
  return PRESENT_RX.test(s) || ABSENT_RX.test(s);
}

export function isPresentMark(value) {
  return PRESENT_RX.test(String(value ?? '').trim());
}

/**
 * Pair Quiz raw score columns with their adjacent percentage columns (unnamed next column).
 * Example: [{label:'Q1', value:'39'}, {label:'Column E', value:'98.75'}]
 *       -> [{label:'Q1', value:'39', pct:'98.75%'}]
 */
export function formatQuizFields(fields) {
  const out = [];
  const list = fields || [];
  for (let i = 0; i < list.length; i++) {
    const curr = list[i];
    const next = list[i + 1];

    if (!isUnnamedColumnLabel(curr.label) && next && isPercentageHeader(next.label)) {
      const rawVal = String(curr.value ?? '').trim();
      const pctVal = String(next.value ?? '').trim();
      const pctFormatted =
        pctVal === '' ? '' : pctVal.endsWith('%') ? pctVal : `${pctVal}%`;

      out.push({
        label: curr.label,
        value: rawVal,
        pct: pctFormatted,
      });
      i++; // skip paired percentage column
    } else {
      out.push({
        label: curr.label,
        value: String(curr.value ?? '').trim(),
        pct: '',
      });
    }
  }
  return out;
}

/**
 * Summarize Attendance columns grouped by Month header + all subsequent unnamed day columns
 * until the next Month header (stopping before trailing non-day numeric summary columns).
 * Returns { rows: [{ label: Month, attended, days, value: "X / Y days" }], summary: "X / Y days" }.
 */
export function summarizeAttendanceFields(fields) {
  const list = fields || [];
  const monthRows = [];
  let totalAttended = 0;
  let totalDays = 0;

  let i = 0;
  while (i < list.length) {
    const curr = list[i];
    if (!isUnnamedColumnLabel(curr.label)) {
      const currVal = String(curr.value ?? '').trim();
      const currIsDay = isAttendanceMark(currVal) || currVal === '';

      // Scan all unnamed columns under this Month header until the next named header
      // or a non-day summary value (e.g. "17" total or "100.00" percentage)
      const dayValues = [];
      if (currIsDay) {
        dayValues.push(currVal);
      }

      let j = i + 1;
      while (j < list.length && isUnnamedColumnLabel(list[j].label)) {
        const val = String(list[j].value ?? '').trim();
        if (isAttendanceMark(val) || val === '') {
          dayValues.push(val);
          j++;
        } else {
          break;
        }
      }

      // Trim trailing blank cells (e.g. empty spacer columns before summary totals)
      while (dayValues.length > 0 && !isAttendanceMark(dayValues[dayValues.length - 1])) {
        dayValues.pop();
      }

      if (dayValues.length > 0) {
        const attended = dayValues.filter((v) => isPresentMark(v)).length;
        const days = dayValues.length;
        totalAttended += attended;
        totalDays += days;
        monthRows.push({
          label: curr.label,
          attended,
          days,
          value: `${attended} / ${days} ${days === 1 ? 'day' : 'days'}`,
        });
        i = j;
        continue;
      }
    }
    i++;
  }

  if (monthRows.length > 0) {
    return {
      rows: monthRows,
      summary: `${totalAttended} / ${totalDays} ${totalDays === 1 ? 'day' : 'days'}`,
    };
  }

  // Fallback for already-summarized attendance tables without day marks
  return {
    rows: list.map((f) => ({ label: f.label, value: String(f.value ?? '').trim() })),
    summary: '',
  };
}
