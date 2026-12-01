'use strict';

// Weekly lead → Telegram delivery report from one read-only YDB snapshot.
// Input: the result of the query below copied from the YDB console (columns aligned with spaces,
// or TSV), or exported as CSV with a header.
// Output: aggregates only. No lead IDs, names, phones or payloads are printed.
//
// Before running, check YDB_LEADS_TABLE and YDB_TELEGRAM_OUTBOX_TABLE of the function version
// and replace `leads` and `telegram_outbox` if they are overridden (see docs/monitoring.md).
// Keep the backticks: the function accepts names with '-', which YQL parses only when quoted.
// Set the Monday (MSK) of the week in the first line. One statement, so every read uses one snapshot.
//
// $week = Date('2026-11-16');
// $start = CAST($week AS Timestamp) - Interval('PT3H');
// $end = $start + Interval('P7D');
// $o = (SELECT notification_id, status, attempts, created_at, delivered_at
//       FROM `telegram_outbox` WHERE kind = 'lead_created');
// $rows = (
//     SELECT
//         COALESCE(l.lead_id, o.notification_id) AS id,
//         l.created_at AS lead_created_at,
//         o.created_at AS outbox_created_at,
//         o.status AS status,
//         o.attempts AS attempts,
//         o.delivered_at AS delivered_at,
//         l.lead_id IS NULL AS no_lead,
//         o.notification_id IS NULL AS no_outbox
//     FROM `leads` AS l
//     FULL JOIN $o AS o ON l.lead_id = o.notification_id
//     WHERE COALESCE(l.created_at, o.created_at) >= $start
//       AND COALESCE(l.created_at, o.created_at) < $end
// );
// $meta = (
//     SELECT
//         0 AS sort_key,
//         'meta'u AS row_type,
//         CurrentUtcTimestamp() AS snapshot_t,
//         $week AS week_start_msk,
//         (SELECT COUNT(*) FROM $rows) AS expected_rows,
//         (SELECT MAX(created_at) FROM `leads`) AS latest_lead_created_at,
//         (SELECT MAX(created_at) FROM `telegram_outbox`) AS latest_outbox_created_at,
//         (SELECT MAX(delivered_at) FROM `telegram_outbox`) AS latest_delivered_at
// );
// $data = (SELECT 1 AS sort_key, 'lead'u AS row_type, CurrentUtcTimestamp() AS snapshot_t, r.* FROM $rows AS r);
// SELECT * FROM (SELECT * FROM $meta UNION ALL SELECT * FROM $data)
// ORDER BY sort_key, lead_created_at;
//
// Usage: node scripts/telegram-delivery-report.cjs [--week 2026-11-16] [--threshold-minutes 10]
//        [--cutoff 2026-11-23T00:00:00+03:00] < snapshot.tsv

const US_PER_MS = 1000;
const US_PER_SECOND = 1000 * US_PER_MS;
const US_PER_MINUTE = 60 * US_PER_SECOND;
const MSK_OFFSET_US = 3 * 60 * US_PER_MINUTE;
const DAY_US = 24 * 60 * US_PER_MINUTE;
const DEFAULT_THRESHOLD_MINUTES = '10';
const LEAD_COLUMNS = ['id', 'lead_created_at', 'outbox_created_at', 'status', 'attempts', 'delivered_at', 'no_lead', 'no_outbox'];
const META_COLUMNS = ['snapshot_t', 'week_start_msk', 'expected_rows', 'latest_lead_created_at', 'latest_outbox_created_at', 'latest_delivered_at'];
const OPEN_STATUSES = new Set(['pending', 'sending']);

// RFC 4180 fields: quotes, doubled quotes and separators inside quotes.
function splitDelimited(line, separator) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"' && line[i + 1] === '"') { cell += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.trim() === '') { cell = ''; quoted = true; }
    else if (char === separator) { cells.push(cell); cell = ''; }
    else cell += char;
  }
  if (quoted) throw new Error('unterminated_quote');
  cells.push(cell);
  return cells.map(value => value.trim());
}

function parseTable(text) {
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== '');
  if (lines.length === 0) throw new Error('empty_input');
  const separator = lines[0].includes('\t') ? '\t' : lines[0].includes(',') ? ',' : null;
  const split = line => (separator ? splitDelimited(line, separator) : line.trim().split(/ {2,}/));
  const header = split(lines[0]);
  for (const column of ['row_type', ...LEAD_COLUMNS, ...META_COLUMNS]) {
    if (!header.includes(column)) throw new Error(`missing_column_${column}`);
  }
  return lines.slice(1).map(line => {
    const cells = split(line);
    if (cells.length !== header.length) throw new Error('column_count_mismatch');
    return Object.fromEntries(header.map((column, index) => [column, cells[index]]));
  });
}

const isNull = value => value === undefined || value === '' || /^null$/i.test(value);

// ISO 8601 with a zone, kept to the microsecond as YDB stores it. Rejects dates
// that do not exist instead of rolling them over (2026-02-30 is not 2 March).
const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;
function timeUs(value, field) {
  if (isNull(value)) return null;
  const match = ISO.exec(value);
  if (!match) throw new Error(`invalid_time_${field}`);
  const [, y, mo, d, h, mi, s, fraction = '', zone] = match;
  const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  const check = new Date(ms);
  if (check.getUTCFullYear() !== Number(y) || check.getUTCMonth() !== Number(mo) - 1 || check.getUTCDate() !== Number(d)
    || check.getUTCHours() !== Number(h) || check.getUTCMinutes() !== Number(mi) || check.getUTCSeconds() !== Number(s)) {
    throw new Error(`invalid_time_${field}`);
  }
  let offsetUs = 0;
  if (zone !== 'Z') {
    const [oh, om] = zone.slice(1).split(':').map(Number);
    if (oh > 23 || om > 59) throw new Error(`invalid_time_${field}`);
    offsetUs = (zone[0] === '+' ? 1 : -1) * (oh * 60 + om) * US_PER_MINUTE;
  }
  return ms * US_PER_MS + Number(fraction.padEnd(6, '0')) - offsetUs;
}

function isoUs(us) {
  const ms = Math.floor(us / US_PER_MS);
  return `${new Date(ms).toISOString().slice(0, 19)}.${String(us - Math.floor(us / US_PER_SECOND) * US_PER_SECOND).padStart(6, '0')}Z`;
}

function bool(value, field) {
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  throw new Error(`invalid_bool_${field}`);
}

function count(value, field) {
  if (!/^\d+$/.test(value ?? '')) throw new Error(`invalid_count_${field}`);
  return Number(value);
}

// Decimal minutes to whole microseconds without binary rounding: 4.1 → 246000000.
function thresholdUs(minutes) {
  const text = String(minutes).trim();
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new Error('invalid_threshold');
  const [, whole, fraction = ''] = match;
  const scale = 10n ** BigInt(fraction.length);
  const numerator = (BigInt(whole) * scale + BigInt(fraction || '0')) * BigInt(US_PER_MINUTE);
  if (numerator % scale !== 0n) throw new Error('invalid_threshold');
  const us = numerator / scale;
  if (us <= 0n || us > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('invalid_threshold');
  return Number(us);
}

function weekStartUs(week) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week ?? '')) throw new Error('invalid_week');
  const day = timeUs(`${week}T00:00:00Z`, 'week');
  if (new Date(day / US_PER_MS).getUTCDay() !== 1) throw new Error('week_must_start_on_monday');
  return day - MSK_OFFSET_US;
}

function normalizeLead(raw) {
  if (isNull(raw.id)) throw new Error('invalid_id');
  return {
    id: raw.id,
    createdAt: timeUs(raw.lead_created_at, 'lead_created_at'),
    outboxCreatedAt: timeUs(raw.outbox_created_at, 'outbox_created_at'),
    status: isNull(raw.status) ? '' : raw.status,
    attempts: isNull(raw.attempts) ? null : count(raw.attempts, 'attempts'),
    deliveredAt: timeUs(raw.delivered_at, 'delivered_at'),
    noLead: bool(raw.no_lead, 'no_lead'),
    noOutbox: bool(raw.no_outbox, 'no_outbox'),
  };
}

function normalizeMeta(raw) {
  const latest = ['latest_lead_created_at', 'latest_outbox_created_at', 'latest_delivered_at']
    .map(field => timeUs(raw[field], field))
    .filter(value => value !== null);
  const snapshot = timeUs(raw.snapshot_t, 'snapshot_t');
  if (snapshot === null) throw new Error('invalid_time_snapshot_t');
  // The console prints a Date as midnight UTC: 2026-11-23T00:00:00.000000Z.
  const week = /^\d{4}-\d{2}-\d{2}T00:00:00(?:\.0+)?Z$/.test(raw.week_start_msk ?? '')
    ? raw.week_start_msk.slice(0, 10)
    : raw.week_start_msk;
  return {
    snapshot,
    week,
    expectedRows: count(raw.expected_rows, 'expected_rows'),
    latestWrite: latest.length === 0 ? null : Math.max(...latest),
  };
}

// Nearest-rank percentile (p95). The median of an even sample averages the two central values.
function percentile(sorted, p) {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}
function median(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function share(numerator, denominator) {
  return denominator === 0 ? null : { numerator, denominator, value: numerator / denominator };
}

const seconds = us => Math.round(us / (US_PER_SECOND / 10)) / 10;
const exactSeconds = us => us / US_PER_SECOND;

function report(rows, { week, thresholdMinutes = DEFAULT_THRESHOLD_MINUTES, cutoff } = {}) {
  // 'meta'/'lead' as base64 means the console showed String columns as binary.
  if (rows.some(row => row.row_type === 'bWV0YQ==' || row.row_type === 'bGVhZA==')) throw new Error('row_type_shown_as_binary');
  const metaRows = rows.filter(row => row.row_type === 'meta');
  if (metaRows.length !== 1) throw new Error('expected_one_meta_row');
  const meta = normalizeMeta(metaRows[0]);
  if (week !== undefined && week !== meta.week) throw new Error('week_mismatch');
  const D = thresholdUs(thresholdMinutes);
  const snapshot = meta.snapshot;
  const T = cutoff === undefined ? snapshot : timeUs(cutoff, 'cutoff');
  if (T > snapshot) throw new Error('cutoff_after_snapshot');
  const start = weekStartUs(meta.week);
  const end = start + 7 * DAY_US;
  if (T < start) throw new Error('cutoff_before_week');
  // The console does not expose the read version of the snapshot. Assuming the function and YDB
  // clocks agree, it lies between the latest write seen in the data and the query clock, so the
  // report describes the observed snapshot. An earlier cutoff cannot be reconstructed: rows saved
  // after it are indistinguishable.
  const historical = T !== snapshot;

  const leadRows = rows.filter(row => row.row_type !== 'meta');
  if (leadRows.some(row => row.row_type !== 'lead')) throw new Error('unknown_row_type');
  // Every row carries the query clock, so rows from different runs cannot be mixed.
  if (leadRows.some(row => timeUs(row.snapshot_t, 'snapshot_t') !== snapshot)) throw new Error('expected_one_snapshot');
  // One record per full ID; an identical repeat is ignored, a conflicting one stops the report.
  const byId = new Map();
  let duplicatesIgnored = 0;
  for (const row of leadRows.map(normalizeLead)) {
    const key = `${row.noLead ? 'outbox' : 'lead'}:${row.id}`;
    const seen = byId.get(key);
    if (!seen) byId.set(key, row);
    else if (JSON.stringify(seen) === JSON.stringify(row)) duplicatesIgnored += 1;
    else throw new Error('conflicting_duplicate_id');
  }
  const unique = [...byId.values()];
  // The console truncates long results; the row count from the same snapshot detects it.
  if (unique.length !== meta.expectedRows) throw new Error('row_count_mismatch');

  // In the observed snapshot every visible row of the week counts, even one stamped after the
  // query clock (clock skew). A historical cutoff keeps rows stamped by T only.
  const inWeek = at => at !== null && at >= start && at < end && (!historical || at <= T);
  const outboxWithoutLead = unique.filter(row => row.noLead && inWeek(row.outboxCreatedAt)).length;
  const seen = unique.filter(row => !row.noLead && inWeek(row.createdAt));
  const stampedAfterClock = seen.filter(lead => lead.createdAt > snapshot).length;
  // In the observed snapshot a visible delivery counts even if stamped after the query clock.
  const isDelivered = lead => !lead.noOutbox && lead.deliveredAt !== null && (!historical || lead.deliveredAt <= T);
  const deliveredBeforeCreated = seen.filter(lead => isDelivered(lead) && lead.deliveredAt < lead.createdAt).length;
  const skew = (meta.latestWrite !== null && meta.latestWrite > snapshot) || stampedAfterClock > 0 || deliveredBeforeCreated > 0;
  // The read version is at least the latest write seen. Only if that write is not earlier than T
  // does the snapshot contain every row committed before T (clocks agreeing).
  const coversCutoff = meta.latestWrite !== null && meta.latestWrite >= T && !skew;

  const buckets = { delivered: 0, open: 0, failed: 0, no_outbox: 0, unknown_at_cutoff: 0 };
  const delays = [];
  const openAges = [];
  let mature = 0;
  let onTime = 0;
  let retried = 0;
  let delayUnknown = 0;
  let ageUnknown = 0;
  for (const lead of seen) {
    const delivered = isDelivered(lead);
    if (lead.attempts !== null && lead.attempts > 1) retried += 1;
    // Delivery stamped before creation (another instance's clock): the delivery counts, its
    // duration does not, and it is left out of on-time shares and quantiles.
    const validDelay = delivered && lead.deliveredAt >= lead.createdAt;
    if (lead.noOutbox) buckets.no_outbox += 1;
    else if (delivered) {
      buckets.delivered += 1;
      if (validDelay) delays.push(lead.deliveredAt - lead.createdAt);
      else delayUnknown += 1;
    } else if (historical) buckets.unknown_at_cutoff += 1;
    else if (OPEN_STATUSES.has(lead.status)) {
      buckets.open += 1;
      if (lead.createdAt <= T) openAges.push(T - lead.createdAt);
      else ageUnknown += 1;
    } else if (lead.status === 'failed') buckets.failed += 1;
    else buckets.unknown_at_cutoff += 1;

    if (lead.createdAt + D <= T && !(delivered && !validDelay)) {
      mature += 1;
      if (validDelay && lead.deliveredAt - lead.createdAt <= D) onTime += 1;
    }
  }
  delays.sort((a, b) => a - b);

  return {
    week_start_msk: meta.week,
    basis: historical ? 'historical_cutoff' : 'observed_snapshot',
    cutoff: isoUs(T),
    snapshot: {
      query_clock: isoUs(snapshot),
      latest_write_seen: meta.latestWrite === null ? null : isoUs(meta.latestWrite),
      // If the clocks agree, rows committed inside this window may be missing from the snapshot.
      // Exact to the microsecond; null when the clocks disagree and the window is not valid.
      read_version_window_seconds: meta.latestWrite === null || skew ? null : exactSeconds(snapshot - meta.latestWrite),
      // A write stamped after the query clock, or a delivery stamped before its lead, means the
      // clocks disagree.
      clock_skew_suspected: skew,
    },
    period: T >= end ? 'full' : 'interim',
    threshold_minutes: D / US_PER_MINUTE,
    rows: { expected: meta.expectedRows, duplicates_ignored: duplicatesIgnored },
    // For a historical cutoff the cohort is unknown: `seen` may include leads saved after T.
    leads: historical ? null : seen.length,
    leads_seen_created_by_cutoff: seen.length,
    buckets,
    outbox_without_lead: outboxWithoutLead,
    delivered_by_cutoff: historical ? null : share(buckets.delivered, seen.length),
    delivered_within_threshold: historical ? null : share(onTime, mature),
    young: historical ? null : seen.filter(lead => lead.createdAt + D > T).length,
    // A lead delivered by T was saved before T (lead and outbox are written in one transaction), so
    // its count is exact and the shares over all visible leads are lower bounds, provided no lead
    // was deleted after T and the clocks of function instances and YDB agree.
    // Only when the snapshot is known to contain T: if the latest write seen is earlier than T, the
    // read version may precede T and rows saved before T may be missing.
    historical_lower_bounds: historical && coversCutoff ? {
      delivered_by_cutoff: share(buckets.delivered, seen.length),
      delivered_within_threshold: share(onTime, mature),
    } : null,
    historical_lower_bounds_unknown: historical && !coversCutoff ? 'snapshot_may_precede_cutoff' : null,
    // Durations of the deliveries visible in the snapshot; with a historical cutoff that the
    // snapshot may not cover they describe visible rows only.
    delivery_seconds: delays.length === 0 ? null : {
      rows: historical && !coversCutoff ? 'visible_only' : 'snapshot',
      n: delays.length,
      median: seconds(median(delays)),
      p95: seconds(percentile(delays, 0.95)),
      max: seconds(delays[delays.length - 1]),
    },
    delivery_duration_unknown: delayUnknown,
    open: historical ? null : {
      n: openAges.length + ageUnknown,
      max_age_seconds: openAges.length === 0 ? null : seconds(Math.max(...openAges)),
      overdue: openAges.filter(age => age > D).length,
      age_unknown: ageUnknown,
    },
    // Attempts are stored without history: retries are those known at the snapshot, even after T.
    retried_leads: { n: retried, as_of: 'snapshot' },
    recipient_messages: 'unknown',
  };
}

function args(argv) {
  const options = {};
  const seenFlags = new Set();
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]];
    if (value === undefined) throw new Error(`missing_value_${flag}`);
    if (seenFlags.has(flag)) throw new Error(`duplicate_argument_${flag}`);
    seenFlags.add(flag);
    if (flag === '--week') options.week = value;
    else if (flag === '--threshold-minutes') options.thresholdMinutes = value;
    else if (flag === '--cutoff') options.cutoff = value;
    else throw new Error(`unknown_argument_${flag}`);
  }
  return options;
}

if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => {
    try {
      console.log(JSON.stringify(report(parseTable(input), args(process.argv.slice(2))), null, 2));
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'report_failed');
      process.exitCode = 1;
    }
  });
}

module.exports = { parseTable, report, thresholdUs, timeUs };
