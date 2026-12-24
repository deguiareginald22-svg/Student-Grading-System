const UNNAMED_COL_RX = /^Column [A-Z]+$/i;
const PRESENT_RX = /^(true|t|1|p|present|yes|y|✓|✔)$/i;
const ABSENT_RX = /^(false|f|0|a|absent|no|n|x)$/i;

export function isUnnamedColumnLabel(label) {
  return UNNAMED_COL_RX.test(String(label || '').trim());
}

export function isAttendanceMark(value) {
  const s = String(value ?? '').trim();
  return PRESENT_RX.test(s) || ABSENT_RX.test(s);
}

export function isPresentMark(value) {
  return PRESENT_RX.test(String(value ?? '').trim());
}

/**
 * Pair Quiz raw score columns with their adjacent unnamed percentage columns.
 * Example: [{label:'Q1', value:'39'}, {label:'Column E', value:'98.75'}]
 *       -> [{label:'Q1', value:'39', pct:'98.75%'}]
 */
export function formatQuizFields(fields) {
  const out = [];
  const list = fields || [];
  for (let i = 0; i < list.length; i++) {
    const curr = list[i];
    const next = list[i + 1];

    if (
      !isUnnamedColumnLabel(curr.label) &&
      next &&
      isUnnamedColumnLabel(next.label)
    ) {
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
 * Summarize Attendance columns grouped by Month header + unnamed day columns.
 * Returns only { label: Month, value: "X / Y days" } entries when month/day marks exist,
 * plus an overall summary string (e.g. "16 / 17 days").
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
      const groupValues = [];
      if (isAttendanceMark(curr.value) || String(curr.value ?? '').trim() === '') {
        groupValues.push(curr.value);
      }

      let j = i + 1;
      while (
        j < list.length &&
        isUnnamedColumnLabel(list[j].label) &&
        isAttendanceMark(list[j].value)
      ) {
        groupValues.push(list[j].value);
        j++;
      }

      const marked = groupValues.filter((v) => isAttendanceMark(v));
      if (marked.length > 0) {
        const attended = marked.filter((v) => isPresentMark(v)).length;
        const days = marked.length;
        totalAttended += attended;
        totalDays += days;
        monthRows.push({
          label: curr.label,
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

  // Fallback for already-summarized attendance tables without boolean day marks
  return {
    rows: list.map((f) => ({ label: f.label, value: String(f.value ?? '').trim() })),
    summary: '',
  };
}
