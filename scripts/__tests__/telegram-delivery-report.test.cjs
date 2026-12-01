const assert = require('node:assert/strict');
const test = require('node:test');
const { parseTable, report, thresholdUs, timeUs } = require('../telegram-delivery-report.cjs');

// Week 2026-11-16 (Mon) .. 2026-11-23 (Mon) 00:00 MSK = 2026-11-15T21:00Z .. 2026-11-22T21:00Z.
// Rows are shaped like parseTable output of the console copy: strings, NULL for missing values.
const WEEK = '2026-11-16';
let seq = 0;
function lead({ created, delivered = null, status = delivered ? 'sent' : 'pending', attempts = 1, id, noOutbox = false, noLead = false }) {
  seq += 1;
  return {
    row_type: 'lead',
    id: id ?? `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    lead_created_at: noLead ? 'NULL' : created,
    outbox_created_at: noOutbox ? 'NULL' : created,
    status: noOutbox ? 'NULL' : status,
    attempts: noOutbox ? 'NULL' : String(attempts),
    delivered_at: delivered ?? 'NULL',
    no_lead: String(noLead),
    no_outbox: String(noOutbox),
  };
}
function meta(snapshot, leads, { week = WEEK, expected = leads.length } = {}) {
  const times = leads.flatMap(row => [row.lead_created_at, row.outbox_created_at, row.delivered_at]).filter(v => v !== 'NULL');
  const latest = times.sort().at(-1) ?? 'NULL';
  return {
    row_type: 'meta', snapshot_t: snapshot, week_start_msk: week, expected_rows: String(expected),
    latest_lead_created_at: latest, latest_outbox_created_at: 'NULL', latest_delivered_at: 'NULL',
  };
}
// Every lead row carries the query clock of its run, as the console prints it.
const stamp = (snapshot, leads) => leads.map(row => ({ ...row, snapshot_t: snapshot }));
const snap = (snapshot, leads, options) => [meta(snapshot, leads, options), ...stamp(snapshot, leads)];
const pair = s => [s.numerator, s.denominator];
const sum = buckets => Object.values(buckets).reduce((a, b) => a + b, 0);

test('a truly empty result carries the snapshot and gives zero leads and no numeric shares', () => {
  const r = report(snap('2026-11-23T09:00:00.000000Z', []), { week: WEEK });
  assert.equal(r.leads, 0);
  assert.equal(r.delivered_by_cutoff, null);
  assert.equal(r.delivered_within_threshold, null);
  assert.equal(r.delivery_seconds, null);
  assert.equal(r.snapshot.latest_write_seen, null);
});

test('club example: one mature on-time delivery and one young pending lead → 1/2 by cutoff, 1/1 on time', () => {
  const r = report(snap('2026-11-18T12:00:00.000000Z', [
    lead({ created: '2026-11-18T11:00:00.000000Z', delivered: '2026-11-18T11:00:30.000000Z' }),
    lead({ created: '2026-11-18T11:55:00.000000Z' }),
  ]), { week: WEEK, thresholdMinutes: '10' });
  assert.equal(r.basis, 'observed_snapshot');
  assert.deepEqual(pair(r.delivered_by_cutoff), [1, 2]);
  assert.deepEqual(pair(r.delivered_within_threshold), [1, 1]);
  assert.equal(r.young, 1);
  assert.deepEqual(r.open, { n: 1, max_age_seconds: 300, overdue: 0, age_unknown: 0 });
  assert.equal(sum(r.buckets), r.leads);
  assert.equal(r.snapshot.read_version_window_seconds, 300);
});

test('interim Wednesday cutoff counts the Monday delivery only; the full-week boundary also gives 1/1', () => {
  const monday = lead({ created: '2026-11-16T07:00:00.000000Z', delivered: '2026-11-16T07:00:04.000000Z' });
  const thursday = lead({ created: '2026-11-19T07:00:00.000000Z' });
  const interim = report(snap('2026-11-20T12:00:00.000000Z', [monday, thursday]), {
    week: WEEK, cutoff: '2026-11-18T12:00:00Z',
  });
  assert.equal(interim.period, 'interim');
  assert.equal(interim.leads_seen_created_by_cutoff, 1);
  assert.deepEqual(pair(interim.historical_lower_bounds.delivered_by_cutoff), [1, 1]);

  const full = report(snap('2026-11-22T21:00:00.000000Z', [monday]), { week: WEEK });
  assert.equal(full.period, 'full');
  assert.equal(full.basis, 'observed_snapshot');
  assert.deepEqual(pair(full.delivered_by_cutoff), [1, 1]);
});

test('a lead saved after a historical cutoff makes its shares unknown; retries are as of the snapshot', () => {
  const midnight = '2026-11-22T21:00:00.000000Z';
  const monday = lead({ created: '2026-11-16T07:00:00.000000Z', delivered: '2026-11-16T07:00:04.000000Z' });
  // A snapshot taken at midnight: the late-saved lead is not in it yet.
  const atMidnight = report(snap(midnight, [monday]), { week: WEEK });
  assert.equal(atMidnight.leads, 1);
  assert.equal(atMidnight.open.n, 0);
  // A later snapshot cannot tell when the Sunday lead was saved, nor when it was retried.
  const late = lead({ created: '2026-11-22T20:59:59.000000Z', attempts: 2 });
  const r = report(snap('2026-11-23T09:00:00.000000Z', [monday, late]), { week: WEEK, cutoff: midnight });
  assert.equal(r.basis, 'historical_cutoff');
  assert.equal(r.leads, null);
  assert.equal(r.delivered_by_cutoff, null);
  assert.equal(r.delivered_within_threshold, null);
  assert.equal(r.open, null);
  assert.equal(r.leads_seen_created_by_cutoff, 2);
  // The latest write seen (20:59:59) is earlier than T: the read version may precede T.
  assert.equal(r.historical_lower_bounds, null);
  assert.equal(r.historical_lower_bounds_unknown, 'snapshot_may_precede_cutoff');
  assert.deepEqual(r.retried_leads, { n: 1, as_of: 'snapshot' });
});

test('historical lower bounds only when the snapshot is known to contain the cutoff', () => {
  const T = '2026-11-20T12:00:00.000000Z';
  const delivered = lead({ created: '2026-11-18T10:00:00.000000Z', delivered: '2026-11-18T10:00:05.000000Z' });
  // Owner's case: another session saved a mature pending lead before T, the held snapshot misses it.
  // The latest write seen (18.11) is earlier than T, so the bounds are unknown, not 1/1.
  const held = report(snap('2026-11-21T12:00:00.000000Z', [delivered]), { week: WEEK, cutoff: T });
  assert.equal(held.historical_lower_bounds, null);
  assert.equal(held.historical_lower_bounds_unknown, 'snapshot_may_precede_cutoff');
  assert.equal(held.delivery_seconds.rows, 'visible_only');
  // A write at or after T proves the read version is not earlier than T.
  const later = lead({ created: '2026-11-20T13:00:00.000000Z' });
  const covered = report(snap('2026-11-21T12:00:00.000000Z', [delivered, later]), { week: WEEK, cutoff: T });
  assert.deepEqual(pair(covered.historical_lower_bounds.delivered_by_cutoff), [1, 1]);
  assert.equal(covered.historical_lower_bounds_unknown, null);
  assert.equal(covered.delivery_seconds.rows, 'snapshot');
});

test('delivery after the cutoff does not count as delivered by the cutoff', () => {
  const r = report(snap('2026-11-23T09:00:00.000000Z', [
    lead({ created: '2026-11-22T20:30:00.000000Z', delivered: '2026-11-22T21:30:00.000000Z' }),
  ]), { week: WEEK, cutoff: '2026-11-22T21:00:00Z' });
  assert.equal(r.buckets.delivered, 0);
  assert.equal(r.buckets.unknown_at_cutoff, 1);
  assert.deepEqual(pair(r.historical_lower_bounds.delivered_by_cutoff), [0, 1]);
  assert.deepEqual(pair(r.historical_lower_bounds.delivered_within_threshold), [0, 1]);
});

test('long delivery, terminal failure and overdue open leads stay in the mature denominator', () => {
  const r = report(snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:45:00.000000Z', attempts: 4 }),
    lead({ created: '2026-11-17T11:00:00.000000Z', status: 'failed', attempts: 5 }),
    lead({ created: '2026-11-20T10:00:00.000000Z', attempts: 2 }),
  ]), { week: WEEK, thresholdMinutes: 10 });
  assert.deepEqual(r.buckets, { delivered: 1, open: 1, failed: 1, no_outbox: 0, unknown_at_cutoff: 0 });
  assert.deepEqual(pair(r.delivered_within_threshold), [0, 3]);
  assert.equal(r.delivery_seconds.max, 2700);
  assert.deepEqual(r.open, { n: 1, max_age_seconds: 7200, overdue: 1, age_unknown: 0 });
  assert.deepEqual(r.retried_leads, { n: 3, as_of: 'snapshot' });
  assert.equal(r.recipient_messages, 'unknown');
});

test('a lead without an outbox row is counted and shown; an outbox row without a lead is kept out of the cohort', () => {
  const r = report(snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-17T10:00:00.000000Z', noOutbox: true }),
    lead({ created: '2026-11-17T11:00:00.000000Z', delivered: '2026-11-17T11:00:03.000000Z', noLead: true }),
  ]), { week: WEEK });
  assert.equal(r.leads, 1);
  assert.equal(r.buckets.no_outbox, 1);
  assert.equal(r.outbox_without_lead, 1);
  assert.deepEqual(pair(r.delivered_by_cutoff), [0, 1]);
});

test('IDs sharing a prefix are different leads; an identical repeat is ignored, a conflicting one stops', () => {
  const snapshot = '2026-11-20T12:00:00.000000Z';
  const a = lead({ id: '1234abcd-0000-4000-8000-000000000001', created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:02.000000Z' });
  const b = lead({ id: '1234abcd-0000-4000-8000-000000000002', created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:02.000000Z' });
  assert.equal(report(snap(snapshot, [a, b]), { week: WEEK }).leads, 2);

  const repeated = report([meta(snapshot, [a]), ...stamp(snapshot, [a, { ...a }])], { week: WEEK });
  assert.equal(repeated.leads, 1);
  assert.equal(repeated.rows.duplicates_ignored, 1);
  assert.throws(() => report([meta(snapshot, [a]), ...stamp(snapshot, [a, { ...a, delivered_at: 'NULL', status: 'pending' }])], { week: WEEK }),
    /conflicting_duplicate_id/);
});

test('a truncated copy is rejected even when the missing rows belong to the selected week', () => {
  const leads = [
    lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:02.000000Z' }),
    lead({ created: '2026-11-18T10:00:00.000000Z' }),
  ];
  const [header, first] = snap('2026-11-20T12:00:00.000000Z', leads);
  assert.throws(() => report([header, first], { week: WEEK }), /row_count_mismatch/);
});

test('snapshot metadata is required once, and wrong weeks or cutoffs are rejected', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', [lead({ created: '2026-11-17T10:00:00.000000Z' })]);
  assert.throws(() => report(rows.slice(1), { week: WEEK }), /expected_one_meta_row/);
  assert.throws(() => report([rows[0], ...rows], { week: WEEK }), /expected_one_meta_row/);
  // Lead rows from another run cannot be paired with this meta row, even with the same count.
  assert.throws(() => report([rows[0], { ...rows[1], snapshot_t: '2026-11-20T12:00:01.000000Z' }], { week: WEEK }),
    /expected_one_snapshot/);
  assert.throws(() => report(rows, { week: '2026-11-23' }), /week_mismatch/);
  assert.throws(() => report(rows, { cutoff: '2026-11-21T00:00:00Z' }), /cutoff_after_snapshot/);
  assert.throws(() => report(rows, { cutoff: '2026-11-15T20:59:59Z' }), /cutoff_before_week/);
  assert.throws(() => report(snap('2026-11-20T12:00:00.000000Z', [], { week: '2026-11-17' })), /week_must_start_on_monday/);
  assert.throws(() => report(snap('2026-11-20T12:00:00.000000Z', [], { week: '2026-02-30' })), /invalid_time_week/);
});

test('snapshot and cutoff are compared to the microsecond', () => {
  const rows = snap('2026-11-22T21:00:00.000900Z', [lead({ created: '2026-11-17T10:00:00.000000Z' })]);
  const r = report(rows, { week: WEEK, cutoff: '2026-11-22T21:00:00.000000Z' });
  assert.equal(r.basis, 'historical_cutoff');
  assert.equal(r.open, null);
  assert.equal(report(rows, { week: WEEK, cutoff: '2026-11-22T21:00:00.000900Z' }).basis, 'observed_snapshot');
  assert.equal(timeUs('2026-11-22T21:00:00.000900Z', 't') - timeUs('2026-11-22T21:00:00Z', 't'), 900);
});

test('the median of an even sample averages the two central delays', () => {
  const r = report(snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:00:02.000000Z' }),
    lead({ created: '2026-11-17T11:00:00.000000Z', delivered: '2026-11-17T11:01:40.000000Z' }),
  ]), { week: WEEK });
  assert.equal(r.delivery_seconds.median, 51);
  assert.equal(r.delivery_seconds.p95, 100);
});

test('a fractional threshold keeps its inclusive boundary for maturity, on-time delivery and overdue', () => {
  assert.equal(thresholdUs('4.1'), 246_000_000);
  const r = report(snap('2026-11-17T10:04:06.000000Z', [
    lead({ created: '2026-11-17T10:00:00.000000Z', delivered: '2026-11-17T10:04:06.000000Z' }),
    lead({ created: '2026-11-17T10:00:00.000000Z' }),
  ]), { week: WEEK, thresholdMinutes: '4.1' });
  assert.equal(r.young, 0);
  assert.deepEqual(pair(r.delivered_within_threshold), [1, 2]);
  assert.equal(r.open.overdue, 0);
});

test('CLI values must be unambiguous: a zone is required, impossible dates and endless thresholds fail', () => {
  const rows = snap('2026-11-23T09:00:00.000000Z', [lead({ created: '2026-11-22T19:00:00.000000Z', delivered: '2026-11-22T19:00:05.000000Z' })]);
  assert.throws(() => report(rows, { cutoff: '2026-11-23T00:00:00' }), /invalid_time_cutoff/);
  assert.throws(() => report(rows, { cutoff: '2026-02-30T12:00:00Z' }), /invalid_time_cutoff/);
  for (const bad of ['Infinity', '0', '-5', '1e3', '']) {
    assert.throws(() => report(rows, { thresholdMinutes: bad }), /invalid_threshold/);
  }
  // The same instant written in MSK and in UTC gives the same report.
  assert.deepEqual(report(rows, { cutoff: '2026-11-23T00:00:00+03:00' }), report(rows, { cutoff: '2026-11-22T21:00:00Z' }));
});

// The YDB console layout: columns aligned with spaces, lowercase null, a Date printed as midnight UTC.
// Values are synthetic.
test('reads an empty week exactly as the console prints it', () => {
  const text = [
    'sort_key    row_type    attempts    delivered_at    expected_rows    id    latest_delivered_at    latest_lead_created_at    latest_outbox_created_at    lead_created_at    no_lead    no_outbox    outbox_created_at    snapshot_t    status    week_start_msk',
    '0    meta    null    null    0    null    2026-11-20T10:00:05.000000Z    2026-11-20T10:00:00.000000Z    2026-11-20T10:00:00.000000Z    null    null    null    null    2026-11-30T12:00:00.123456Z    null    2026-11-23T00:00:00.000000Z',
  ].join('\n');
  const r = report(parseTable(text), { week: '2026-11-23' });
  assert.equal(r.week_start_msk, '2026-11-23');
  // A lead row in the same console layout (synthetic ID).
  const withLead = parseTable([
    text.split('\n')[0],
    text.split('\n')[1].replace('    0    null    2026-11-20', '    1    null    2026-11-20'),
    '1    lead    2    2026-11-23T10:01:30.000000Z    null    00000000-0000-4000-8000-00000000c0de    null    null    null    2026-11-23T10:00:00.000000Z    false    false    2026-11-23T10:00:00.000000Z    2026-11-30T12:00:00.123456Z    sent    null',
  ].join('\n'));
  const one = report(withLead, { week: '2026-11-23' });
  assert.deepEqual(pair(one.delivered_by_cutoff), [1, 1]);
  assert.equal(one.delivery_seconds.median, 90);
  assert.deepEqual(one.retried_leads, { n: 1, as_of: 'snapshot' });
  assert.equal(r.leads, 0);
  assert.equal(r.delivered_by_cutoff, null);
  assert.equal(r.snapshot.latest_write_seen, '2026-11-20T10:00:05.000000Z');
  assert.equal(r.snapshot.clock_skew_suspected, false);
  assert.equal(r.period, 'full');
});

test('parses the console copy as TSV or quoted CSV and prints no IDs', () => {
  const columns = ['sort_key', 'row_type', 'snapshot_t', 'week_start_msk', 'expected_rows', 'latest_lead_created_at',
    'latest_outbox_created_at', 'latest_delivered_at', 'id', 'lead_created_at', 'outbox_created_at', 'status', 'attempts',
    'delivered_at', 'no_lead', 'no_outbox'];
  const values = [
    ['0', 'meta', '2026-11-20T12:00:00.000000Z', WEEK, '2', '2026-11-18T10:00:00.000000Z', '2026-11-17T10:00:00.000000Z',
      '2026-11-17T10:01:30.000000Z', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL'],
    ['1', 'lead', '2026-11-20T12:00:00.000000Z', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'synth-0001', '2026-11-17T10:00:00.000000Z',
      '2026-11-17T10:00:00.000000Z', 'sent', '2', '2026-11-17T10:01:30.000000Z', 'false', 'false'],
    ['1', 'lead', '2026-11-20T12:00:00.000000Z', 'NULL', 'NULL', 'NULL', 'NULL', 'NULL', 'synth-0002', '2026-11-18T10:00:00.000000Z',
      'NULL', 'NULL', 'NULL', 'NULL', 'false', 'true'],
  ];
  const tsv = [columns, ...values].map(row => row.join('\t')).join('\n');
  const csv = [columns, ...values].map(row => row.map(cell => `"${cell}"`).join(',')).join('\r\n');
  for (const text of [tsv, csv]) {
    const r = report(parseTable(text), { week: WEEK });
    assert.equal(r.leads, 2);
    assert.equal(r.buckets.no_outbox, 1);
    assert.equal(r.delivery_seconds.median, 90);
    assert.doesNotMatch(JSON.stringify(r), /synth-/);
  }
  // A quoted field keeps its separator and doubled quotes.
  const quoted = [columns.join(','), values[1].map((cell, i) => (i === 8 ? '"synth-0001, ""q"""' : cell)).join(',')].join('\n');
  assert.equal(parseTable(quoted)[0].id, 'synth-0001, "q"');
  assert.throws(() => parseTable('snapshot_t\tid\n'), /missing_column_row_type/);
  assert.throws(() => parseTable(`${columns.join('\t')}\n1\tlead`), /column_count_mismatch/);
});

test('p95 uses the nearest rank on a larger sample', () => {
  // Delays of 1..20 seconds: nearest-rank p95 is the 19th value, the median averages 10 and 11.
  const leads = Array.from({ length: 20 }, (_, i) => {
    const second = String(i + 1).padStart(2, '0');
    return lead({ created: '2026-11-17T10:00:00.000000Z', delivered: `2026-11-17T10:00:${second}.000000Z` });
  });
  const r = report(snap('2026-11-20T12:00:00.000000Z', leads), { week: WEEK });
  assert.equal(r.delivery_seconds.p95, 19);
  assert.equal(r.delivery_seconds.median, 10.5);
});

test('a lead created exactly at the end of the week belongs to the next week', () => {
  const r = report(snap('2026-11-23T09:00:00.000000Z', [
    lead({ created: '2026-11-22T20:59:59.999999Z', delivered: '2026-11-22T21:00:01.000000Z' }),
    lead({ created: '2026-11-22T21:00:00.000000Z' }),
  ]), { week: WEEK });
  assert.equal(r.leads, 1);
});

test('out-of-range offsets, sub-microsecond thresholds and repeated flags are rejected', () => {
  const rows = snap('2026-11-23T09:00:00.000000Z', []);
  assert.throws(() => timeUs('2026-11-22T21:00:00+24:00', 'cutoff'), /invalid_time_cutoff/);
  assert.throws(() => timeUs('2026-11-22T21:00:00+03:60', 'cutoff'), /invalid_time_cutoff/);
  assert.throws(() => report(rows, { thresholdMinutes: '1.00000001' }), /invalid_threshold/);
  assert.equal(thresholdUs('0.0000001'), 6);
});

test('a write stamped after the query clock flags clock skew', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', [lead({ created: '2026-11-20T12:00:05.000000Z' })]);
  assert.equal(report(rows, { week: WEEK }).snapshot.clock_skew_suspected, true);
});

test('row_type shown as base64 by the console stops the report with a clear error', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', []).map(row => ({ ...row, row_type: 'bWV0YQ==' }));
  assert.throws(() => report(rows, { week: WEEK }), /row_type_shown_as_binary/);
});

test('a visible lead stamped after the query clock stays in the report with an unknown age', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', [lead({ created: '2026-11-20T12:00:05.000000Z' })]);
  const r = report(rows, { week: WEEK });
  assert.equal(r.rows.expected, 1);
  assert.equal(r.leads, 1);
  assert.equal(r.buckets.open, 1);
  assert.deepEqual(r.open, { n: 1, max_age_seconds: null, overdue: 0, age_unknown: 1 });
  assert.equal(r.snapshot.read_version_window_seconds, null);
  assert.equal(r.snapshot.clock_skew_suspected, true);
});

test('the read-version window keeps sub-second precision', () => {
  const rows = snap('2026-11-20T12:00:00.040000Z', [lead({ created: '2026-11-20T12:00:00.000000Z' })]);
  assert.equal(report(rows, { week: WEEK }).snapshot.read_version_window_seconds, 0.04);
});

test('a delivery stamped before its lead counts as delivered but not in durations or on-time shares', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-20T10:00:00.000000Z', delivered: '2026-11-20T09:59:58.000000Z' }),
  ]);
  const r = report(rows, { week: WEEK });
  assert.equal(r.buckets.delivered, 1);
  assert.deepEqual(pair(r.delivered_by_cutoff), [1, 1]);
  assert.equal(r.delivery_seconds, null);
  assert.equal(r.delivery_duration_unknown, 1);
  assert.equal(r.delivered_within_threshold, null);
  assert.equal(r.young, 0);
  assert.equal(r.snapshot.clock_skew_suspected, true);
  assert.equal(r.snapshot.read_version_window_seconds, null);
});

test('a negative delay voids historical lower bounds even when a write after T is seen', () => {
  const T = '2026-11-20T12:00:00.000000Z';
  const rows = snap('2026-11-21T12:00:00.000000Z', [
    lead({ created: '2026-11-18T10:00:00.000000Z', delivered: '2026-11-18T10:00:05.000000Z' }),
    lead({ created: '2026-11-18T11:00:00.000000Z', delivered: '2026-11-18T10:59:58.000000Z' }),
    lead({ created: '2026-11-20T13:00:00.000000Z' }),
  ]);
  const r = report(rows, { week: WEEK, cutoff: T });
  assert.equal(r.historical_lower_bounds, null);
  assert.equal(r.snapshot.clock_skew_suspected, true);
});

test('a visible sent lead delivered after the query clock counts as delivered', () => {
  const rows = snap('2026-11-20T12:00:00.000000Z', [
    lead({ created: '2026-11-20T11:59:00.000000Z', delivered: '2026-11-20T12:00:03.000000Z' }),
  ]);
  const r = report(rows, { week: WEEK });
  assert.deepEqual(pair(r.delivered_by_cutoff), [1, 1]);
  assert.equal(r.snapshot.clock_skew_suspected, true);
});

test('a write stamped exactly at T proves coverage; skew voids it', () => {
  const T = '2026-11-20T12:00:00.000000Z';
  const delivered = lead({ created: '2026-11-18T10:00:00.000000Z', delivered: '2026-11-18T10:00:05.000000Z' });
  const atT = lead({ created: T });
  const covered = report(snap('2026-11-21T12:00:00.000000Z', [delivered, atT]), { week: WEEK, cutoff: T });
  assert.deepEqual(pair(covered.historical_lower_bounds.delivered_by_cutoff), [1, 2]);
  const skewed = lead({ created: '2026-11-21T12:00:05.000000Z' });
  const voided = report(snap('2026-11-21T12:00:00.000000Z', [delivered, atT, skewed]), { week: WEEK, cutoff: T });
  assert.equal(voided.historical_lower_bounds, null);
});

test('the SQL template quotes all five table references and types row_type as Utf8', () => {
  const template = require('node:fs').readFileSync(require.resolve('../telegram-delivery-report.cjs'), 'utf8')
    .split('\n').filter(line => line.startsWith('//')).join('\n');
  assert.equal((template.match(/FROM `(leads|telegram_outbox)`/g) ?? []).length, 5);
  assert.doesNotMatch(template, /FROM (leads|telegram_outbox)\b/);
  assert.match(template, /'meta'u AS row_type/);
  assert.match(template, /'lead'u AS row_type/);
});
