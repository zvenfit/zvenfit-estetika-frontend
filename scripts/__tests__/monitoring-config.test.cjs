'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const config = require('../monitoring.config.json');
const dashboard = require('../monitoring.dashboard.json');
const docs = fs.readFileSync(path.join(ROOT, 'docs/monitoring.md'), 'utf8');
const operatorHandoff = fs.readFileSync(path.join(ROOT, 'docs/operator-handoff.md'), 'utf8');
const smokeScript = fs.readFileSync(path.join(ROOT, 'scripts/test-monitoring-alerts.sh'), 'utf8');
const source = [
  'functions/telegram-lead/src/handler.ts',
  'functions/telegram-lead/src/application/retry-worker.ts',
  'functions/telegram-lead/src/application/retry-notifications.ts',
  'functions/telegram-lead/src/telegram/delivery.ts',
  'functions/telegram-lead/src/observability/metrics.ts',
  'functions/telegram-lead/src/observability/ydb.ts',
  'functions/telegram-lead/src/observability/ydb-diagnostics.ts',
]
  .map(filename => fs.readFileSync(path.join(ROOT, filename), 'utf8'))
  .join('\n');
const directMetricsSource = [
  'functions/telegram-lead/src/handler.ts',
  'functions/telegram-lead/src/application/retry-worker.ts',
  'functions/telegram-lead/src/observability/metrics.ts',
  'functions/telegram-lead/src/observability/otel-transport.ts',
]
  .map(filename => fs.readFileSync(path.join(ROOT, filename), 'utf8'))
  .join('\n');

test('every monitored event exists in code and monitoring documentation', () => {
  for (const metric of config.logMetrics) {
    for (const event of metric.events) {
      assert.match(source, new RegExp(`['"]${event}['"]`), `${event} is missing from code`);
      assert.match(docs, new RegExp(`\\b${event}\\b`), `${event} is missing from docs`);
    }
  }
});

test('alert taxonomy, thresholds and notification policy are fully tracked in Git', () => {
  const metricIds = new Set(config.logMetrics.map(metric => metric.id));
  const alertIds = new Set();

  for (const alert of config.alerts) {
    assert.equal(
      Boolean(metricIds.has(alert.metricId) || alert.metricSelector || alert.queries?.length),
      true,
      `${alert.id} has no metric source`,
    );
    assert.equal(alertIds.has(alert.id), false, `${alert.id} is duplicated`);
    assert.match(alert.displayName, /^ZvenFit Estetika · /);
    assert.equal(alert.labels.application, 'zvenfit-estetika-frontend');
    assert.equal(alert.labels.environment, 'production');
    assert.equal(typeof alert.labels.service, 'string');
    assert.equal(typeof alert.labels.resource_id, 'string');
    assert.ok(
      `${config.project}_${alert.id}`.length <= 64,
      `${alert.id} exceeds Monium's project-prefixed alert ID limit`,
    );
    assert.match(docs, new RegExp(`\\b${alert.id}\\b`));
    const expectedNoData =
      alert.id === 'zvenfit_estetika_ydb_storage_usage'
        ? 'WARNING'
        : alert.id === 'zfe_retry_worker_heartbeat'
          ? 'ALARM'
          : 'OK';
    assert.equal(alert.noData, expectedNoData);
    assert.equal(alert.operator === '<' ? alert.alarm < alert.warning : alert.alarm > alert.warning, true);
    alertIds.add(alert.id);
  }

  assert.equal(alertIds.size, 15);
  assert.deepEqual(config.notificationChannels.map(channel => channel.id), [
    'zvenfit_estetika_telegram_alerts',
    'zvenfit_estetika_email_alerts',
  ]);
  assert.deepEqual(config.notificationPolicy, {
    channelIds: ['zvenfit_estetika_telegram_alerts', 'zvenfit_estetika_email_alerts'],
    statuses: ['ALARM', 'WARNING', 'OK'],
    repeatMinutes: 30,
  });
  const slowYdbAlert = config.alerts.find(alert => alert.id === 'zvenfit_estetika_slow_ydb');
  assert.deepEqual(slowYdbAlert.notificationChannelIds, ['zvenfit_estetika_email_alerts']);
  assert.equal(slowYdbAlert.repeatMinutes, 0);
});

test('count-sensitive and caught events use true log aggregates', () => {
  const expected = [
    ['zvenfit_estetika_storage_errors', 'zvenfit_estetika_storage_errors_1m', '3m'],
    ['zfe_permanent_telegram_failures', 'zvenfit_estetika_telegram_failed_1m', '3m'],
    ['zvenfit_estetika_ydb_retries', 'zvenfit_estetika_ydb_retries_5m', '3m'],
    ['zvenfit_estetika_slow_ydb', 'zvenfit_estetika_ydb_slow_5m', '3m'],
    ['zvenfit_estetika_rate_limited', 'zvenfit_estetika_rate_limited_5m', '3m'],
    ['zvenfit_estetika_submission_volume', 'zvenfit_estetika_submissions_5m', '3m'],
    ['zfe_retry_worker_deferred', 'zvenfit_estetika_retry_worker_deferred_1m', '3m'],
    ['zvenfit_estetika_rate_limit_health', 'zvenfit_estetika_rate_limit_errors_5m', '3m'],
    ['zfe_monium_metrics_failures', 'zvenfit_estetika_monium_metrics_failures_5m', '5m'],
  ];

  for (const [alertId, metricId, delay] of expected) {
    const alert = config.alerts.find(item => item.id === alertId);
    const metric = config.logMetrics.find(item => item.id === metricId);
    assert.equal(alert.metricId, metricId);
    assert.match(alert.metricSelector, /service="logging_aggregates"/);
    assert.match(alert.metricSelector, new RegExp(`name="${metricId}"`));
    assert.match(alert.metricSelector, /meta\.application="zvenfit-estetika-frontend"/);
    assert.match(alert.metricSelector, /meta\.environment="production"/);
    assert.match(alert.metricSelector, /meta\.service="zvenfit-estetika-telegram-lead"/);
    assert.equal(alert.delay, delay);
    assert.match(metric.selector, /meta\.application="zvenfit-estetika-frontend"/);
    assert.match(metric.selector, /meta\.environment="production"/);
    assert.match(metric.selector, /meta\.service="zvenfit-estetika-telegram-lead"/);
    assert.match(metric.selector, /resource_id="\*"/);
    const expectedGroupBy =
      metricId === 'zvenfit_estetika_submissions_5m'
        ? ['meta.form_type', 'meta.application', 'meta.environment', 'meta.service']
        : ['meta.application', 'meta.environment', 'meta.service', 'resource_id'];
    assert.deepEqual(metric.groupBy, expectedGroupBy);
    assert.ok(metric.groupBy.length <= 4, `${metricId} exceeds Monium groupBy limit`);
  }
});

test('three deferred passes page while recovered and slow reads remain email diagnostics', () => {
  const alert = config.alerts.find(item => item.id === 'zfe_retry_worker_deferred');
  assert.deepEqual(
    [alert.aggregation, alert.operator, alert.warning, alert.alarm, alert.window, alert.delay, alert.noData, alert.level],
    ['sum', '>', 2, 2.5, '10m', '3m', 'OK', 'CRITICAL'],
  );
  assert.deepEqual(alert.notificationChannelIds, [
    'zvenfit_estetika_telegram_alerts', 'zvenfit_estetika_email_alerts',
  ]);
  for (const id of ['zvenfit_estetika_ydb_retries', 'zvenfit_estetika_slow_ydb']) {
    const diagnostic = config.alerts.find(item => item.id === id);
    assert.equal(diagnostic.level, 'INFO');
    assert.equal(diagnostic.repeatMinutes, 0);
    assert.deepEqual(diagnostic.notificationChannelIds, ['zvenfit_estetika_email_alerts']);
    assert.deepEqual(diagnostic.notificationStatuses, ['ALARM', 'WARNING', 'OK']);
  }
  const storage = config.logMetrics.find(item => item.id === 'zvenfit_estetika_storage_errors_1m');
  assert.deepEqual(storage.events, ['submission_storage_error', 'telegram_delivery_retry_error']);
});

test('direct OTLP is limited to current-state gauges with canonical taxonomy', () => {
  const directAlerts = [config.alerts.find(item => item.id === 'zvenfit_estetika_telegram_backlog')];

  for (const alert of directAlerts) {
    assert.match(alert.metricSelector, /service="zvenfit-estetika-frontend"/);
    assert.match(alert.metricSelector, /application="zvenfit-estetika-frontend"/);
    assert.match(alert.metricSelector, /environment="production"/);
    assert.match(alert.metricSelector, /component="zvenfit-estetika-telegram-lead"/);
    assert.match(alert.metricSelector, /resource_id="zvenfit-estetika-telegram-lead"/);
    assert.equal(alert.delay, '30s');
  }

  assert.doesNotMatch(directMetricsSource, /addCounter/);
  assert.deepEqual(config.directMetrics.labels, {
    application: 'zvenfit-estetika-frontend',
    environment: 'production',
    component: 'zvenfit-estetika-telegram-lead',
    resource_id: 'zvenfit-estetika-telegram-lead',
  });
  assert.equal(config.directMetrics.transport, 'OTLP cumulative gauges');
  assert.match(config.dashboard.telegramQueue.metricSelectors[0], /telegram_pending_notifications/);
  assert.match(directMetricsSource, /telegram_pending_submissions/);
  assert.match(directMetricsSource, /telegram_pending_notifications/);
  assert.match(directMetricsSource, /zvenfit_estetika_retry_worker_heartbeat/);
});

test('YDB latency aggregates and alerts remain query-only with failure phase diagnostics', () => {
  assert.match(source, /tracing:ydb:query\.execute/);
  assert.match(source, /phase: 'query_execute'/);
  // Guard the public phaseFields log keys; runtime tests cover phase aggregation behavior.
  assert.doesNotMatch(source, /session_(?:acquire|create)_(?:attempts|duration_ms|max_duration_ms)\s*:/);
  assert.doesNotMatch(source, /ydb_slow_session_phase/);
  assert.equal('ydbSessionPhases' in config.dashboard, false);
  assert.equal(
    config.logMetrics.some(item => item.id === 'zvenfit_estetika_ydb_slow_session_phases_5m'),
    false,
  );
  assert.match(docs, /\(`session_acquire` \/ `session_create`\) используются только для локализации ошибки/);
  assert.match(docs, /агрегаты `session_\*`, отдельные slow-события и графики session latency не добавляются/);
});

test('slow YDB alert ignores one event, warns on two, and alarms on three in ten minutes', () => {
  const alert = config.alerts.find(item => item.id === 'zvenfit_estetika_slow_ydb');

  assert.deepEqual(
    {
      warning: alert.warning,
      alarm: alert.alarm,
      aggregation: alert.aggregation,
      operator: alert.operator,
      window: alert.window,
    },
    { warning: 1.5, alarm: 2.5, aggregation: 'sum', operator: '>', window: '10m' },
  );
  assert.match(docs, /Единичное превышение остаётся диагностикой/);
  assert.match(docs, /`Warning` требует минимум два превышения за 10 минут/);
  assert.match(docs, /`Alarm` — минимум три/);
});

test('metrics exporter failures use logs so the alert survives a broken OTLP path', () => {
  const metric = config.logMetrics.find(
    item => item.id === 'zvenfit_estetika_monium_metrics_failures_5m',
  );
  const alert = config.alerts.find(item => item.id === 'zfe_monium_metrics_failures');
  const chart = config.dashboard.metricsExporterFailures;
  const widget = dashboard.widgets.find(
    item => item.multiSourceChart?.title === chart.title,
  );

  assert.deepEqual(metric.events, [
    'monium_metrics_export_error',
    'monium_metrics_init_error',
    'monium_metrics_misconfigured',
  ]);
  assert.deepEqual(metric.groupBy, [
    'meta.application',
    'meta.environment',
    'meta.service',
    'resource_id',
  ]);
  assert.equal(metric.synthetic, false);
  assert.equal(alert.metricId, metric.id);
  assert.match(alert.metricSelector, /service="logging_aggregates"/);
  assert.deepEqual(
    {
      aggregation: alert.aggregation,
      warning: alert.warning,
      alarm: alert.alarm,
      window: alert.window,
      delay: alert.delay,
    },
    { aggregation: 'sum', warning: 2, alarm: 5, window: '30m', delay: '5m' },
  );
  assert.match(docs, /три ошибки за 30 минут дают\s+`Warning`/i);
  assert.match(docs, /шесть —\s+`Alarm`/);
  assert.equal(alert.level, 'INFO');
  assert.deepEqual(alert.notificationChannelIds, ['zvenfit_estetika_email_alerts']);
  assert.deepEqual(alert.notificationStatuses, ['ALARM', 'WARNING', 'OK']);
  assert.equal(alert.repeatMinutes, 0);
  assert.match(source, /event === 'monium_metrics_export_error' && logger\.warn/);
  assert.match(source, /['"]monium_metrics_export_completed['"]/);
  assert.match(docs, /`monium_metrics_export_completed`/);
  assert.equal(chart.source, metric.id);
  assert.equal(chart.query, widget.multiSourceChart.targets[0].query);
  assert.equal(chart.pagingAlert, false);
  assert.deepEqual(widget.position, { x: '0', y: '60', w: '36', h: '8' });
  assert.match(operatorHandoff, /zvenfit_estetika_storage_errors_1m/);
  assert.match(operatorHandoff, /zvenfit_estetika_storage_errors/);
  assert.match(operatorHandoff, /ZvenFit Estetika · Хранилище и outbox: ошибки/);
});

test('all log metrics stay within the Monium four-label grouping limit', () => {
  for (const metric of config.logMetrics) {
    assert.ok(
      metric.groupBy.length <= 4,
      `${metric.id} has ${metric.groupBy.length} groupBy labels; Monium allows at most 4`,
    );
  }
});

test('retry health uses the independent log heartbeat and keeps direct gauges diagnostic', () => {
  const heartbeat = config.alerts.find(item => item.id === 'zfe_retry_worker_heartbeat');
  const backlog = config.alerts.find(item => item.id === 'zvenfit_estetika_telegram_backlog');
  const trigger = config.alerts.find(item => item.id === 'zfe_retry_trigger_errors');
  const logHeartbeat = config.logMetrics.find(
    item => item.id === 'zvenfit_estetika_retry_worker_log_heartbeat_1m',
  );

  assert.deepEqual(
    {
      metricId: heartbeat.metricId,
      aggregation: heartbeat.aggregation,
      operator: heartbeat.operator,
      warning: heartbeat.warning,
      alarm: heartbeat.alarm,
      delay: heartbeat.delay,
      noData: heartbeat.noData,
    },
    {
      metricId: 'zvenfit_estetika_retry_worker_log_heartbeat_v2_1m',
      aggregation: 'max',
      operator: '<',
      warning: 0.9,
      alarm: 0.5,
      delay: '3m',
      noData: 'ALARM',
    },
  );
  assert.equal(
    heartbeat.metricSelector,
    '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="logging_aggregates", name="zvenfit_estetika_retry_worker_log_heartbeat_v2_1m"}',
  );
  assert.doesNotMatch(heartbeat.metricSelector, /meta\./);
  assert.equal(heartbeat.window, '5m');
  assert.deepEqual(heartbeat.labels, {
    application: 'zvenfit-estetika-frontend',
    environment: 'production',
    service: 'zvenfit-estetika-telegram-lead',
    resource_id: 'zvenfit-estetika-telegram-lead',
  });
  assert.deepEqual(
    { warning: backlog.warning, alarm: backlog.alarm, aggregation: backlog.aggregation },
    { warning: 600, alarm: 1800, aggregation: 'last' },
  );
  assert.match(trigger.metricSelector, /serverless\.triggers\.access_error_per_second/);
  assert.match(trigger.metricSelector, /serverless\.triggers\.error_per_second/);
  assert.match(trigger.metricSelector, /trigger="a1sc2t1ro4alukatrf99"/);
  assert.deepEqual(logHeartbeat, {
    id: 'zvenfit_estetika_retry_worker_log_heartbeat_1m',
    displayName: 'ZvenFit Estetika · Retry-worker: поставка логов',
    events: ['retry_worker_completed'],
    filters: { resource_id: '*' },
    selector: '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="default", meta.application="zvenfit-estetika-frontend", meta.environment="production", meta.service="zvenfit-estetika-telegram-lead", meta.event="retry_worker_completed", resource_id="*"}',
    aggregation: 'count',
    window: '1m',
    groupBy: ['meta.application', 'meta.environment', 'meta.service', 'resource_id'],
    synthetic: false,
  });

  // Platform log route verified in zvenfit-frontend#119: records live in
  // __serverless-functions__ without meta.* labels, so the aggregate isolates the
  // site and environment by the production project and Estetika's function ID.
  const platformHeartbeat = config.logMetrics.find(
    item => item.id === 'zvenfit_estetika_retry_worker_log_heartbeat_v2_1m',
  );
  assert.deepEqual(platformHeartbeat, {
    id: 'zvenfit_estetika_retry_worker_log_heartbeat_v2_1m',
    displayName: 'ZvenFit Estetika · Retry-worker: поставка событий (тест v2)',
    events: ['retry_worker_completed'],
    sourceType: 'serverless-functions-log',
    selector:
      '{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", source="user", message="retry_worker_completed", resource_id="d4eo2hs99oj4tv1cn0d8"}',
    aggregation: 'count',
    window: '1m',
    groupBy: [],
    synthetic: false,
  });
});

test('platform alerts cover runtime errors, throttling and storage capacity', () => {
  const runtime = config.alerts.find(item => item.id === 'zfe_function_runtime_errors');
  const throttles = config.alerts.find(item => item.id === 'zvenfit_estetika_function_throttles');
  const storage = config.alerts.find(item => item.id === 'zvenfit_estetika_ydb_storage_usage');

  for (const alert of [runtime, throttles]) {
    assert.match(alert.metricSelector, /resource_id="zvenfit-estetika-telegram-lead"/);
    assert.equal(alert.delay, '30s');
  }
  assert.match(runtime.metricSelector, /name="functions_errors"/);
  assert.match(runtime.metricSelector, /cluster="default"/);
  assert.match(runtime.metricSelector, /service="__serverless-functions__"/);
  assert.equal(runtime.aggregation, 'max');
  assert.equal(
    throttles.metricSelector,
    '{project="folder__b1ge1e4iopttj79hfdfm", service="serverless-functions", name="functions_throttles", resource_id="zvenfit-estetika-telegram-lead"}',
  );
  // The alert works on the previous form and is changed separately (#54).
  assert.deepEqual(
    storage.queries.map(query => query.query),
    [
      '{project="folder__b1ge1e4iopttj79hfdfm", service="ydb", name="resources.storage.used_bytes", database.serverless="zvenfit-estetika-leads"}',
      '{project="folder__b1ge1e4iopttj79hfdfm", service="ydb", name="resources.storage.limit_bytes", database.serverless="zvenfit-estetika-leads"}',
      '(A / B) * 100',
    ],
  );
  assert.equal(storage.signal, 'C');
  assert.equal(storage.warning, 70);
  assert.equal(storage.alarm, 85);
  assert.equal(storage.noData, 'WARNING');
});

test('throttling and p95 charts read Cloud Functions metrics by the documented selector', () => {
  const selector = name =>
    `{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", name="${name}", resource_id="zvenfit-estetika-telegram-lead"}`;
  const expected = {
    'Cloud Function: ограничения запуска': selector('functions_throttles'),
    'Cloud Function: длительность p95': `histogram_percentile(95, ${selector('duration_ms_histogram')})`,
  };
  const { functionThrottles, functionDurationP95 } = config.dashboard;

  assert.equal(functionThrottles.metricSelector, expected[functionThrottles.title]);
  assert.equal(functionDurationP95.query, expected[functionDurationP95.title]);
  for (const [title, query] of Object.entries(expected)) {
    const charts = dashboard.widgets.filter(widget => widget.multiSourceChart?.title === title);
    assert.equal(charts.length, 1, title);
    assert.deepEqual(charts[0].multiSourceChart.targets.map(target => target.query), [query]);
  }
});

test('dashboard contains the compact Estetika operational view', () => {
  assert.equal(config.dashboard.id, 'zvenfit-estetika-production-monitoring');
  assert.equal(config.dashboard.title, 'ZvenFit Estetika · production');
  assert.deepEqual(config.dashboard.readingGuide, {
    title: 'Как читать дашборд',
    steps: [
      'Статусы: красный — реагировать; жёлтый — проверить; зелёный — норма.',
      'Поток обращения: Cloud Function → YDB/outbox → Telegram queue → retry-worker.',
      'Диагностика: runtime/throttling и p95 → storage/Telegram errors → YDB query_execute и rate limiter/retry-trigger.',
      'Доставка: сначала размер и возраст очереди, затем heartbeat; окончательная ошибка Telegram означает, что уведомление не доставлено.',
    ],
    note: 'Пустой событийный график при зелёном статусе означает, что ошибок не было. Обновление — раз в минуту.',
    layout: { widthColumns: 36, heightRows: 5 },
  });
  assert.deepEqual(config.dashboard.alertOverview, {
    title: 'Состояние production',
    visualization: 'alert-list',
    source: 'alerts',
    filterStrategy: 'fully-qualified-alert-id-allowlist',
    pageSize: 100,
    layout: { widthColumns: 36, heightRows: 5 },
  });
  assert.match(config.dashboard.runtimeErrors.metricSelector, /functions_errors/);
  assert.equal(
    config.dashboard.runtimeErrors.metricSelector,
    config.alerts.find(item => item.id === 'zfe_function_runtime_errors').metricSelector,
  );
  assert.match(config.dashboard.functionDurationP95.query, /^histogram_percentile\(95,/);
  assert.match(config.dashboard.retryWorkerHeartbeat.metricSelector, /retry_worker_heartbeat/);
  assert.equal(config.dashboard.retryWorkerHeartbeat.pagingAlert, false);
  assert.match(config.dashboard.deliveryErrors.metricSelector, /storage_errors_1m/);
  assert.match(config.dashboard.deliveryErrors.metricSelector, /telegram_failed_1m/);
  assert.equal(config.dashboard.telegramQueue.metricSelectors.length, 2);
  assert.deepEqual(config.dashboard.telegramQueue.layout, {
    widthColumns: 36,
    heightRows: 8,
  });
  assert.deepEqual(config.dashboard.submissionVolume.decomposeBy, ['meta.form_type']);
  assert.match(config.dashboard.submissionVolume.query, /^series_sum\("meta\.form_type",/);
  assert.equal(
    config.dashboard.logPipelineHeartbeat.source,
    'zvenfit_estetika_retry_worker_log_heartbeat_v2_1m',
  );
  const heartbeatWidget = dashboard.widgets.find(
    item => item.multiSourceChart?.title === config.dashboard.logPipelineHeartbeat.title,
  );
  assert.equal(heartbeatWidget.multiSourceChart.targets[0].query, config.dashboard.logPipelineHeartbeat.query);
  assert.match(config.dashboard.logPipelineHeartbeat.query, /service="logging_aggregates"/);
  assert.match(
    config.dashboard.logPipelineHeartbeat.query,
    /name="zvenfit_estetika_retry_worker_log_heartbeat_v2_1m"/,
  );
  assert.equal(config.dashboard.logPipelineHeartbeat.pagingAlert, true);
  assert.match(config.dashboard.ydbQueryHealth.metricSelector, /ydb_retries_5m/);
  assert.match(config.dashboard.ydbQueryHealth.metricSelector, /ydb_slow_5m/);
  assert.equal(config.dashboard.ydbQueryHealth.stablePhase, 'query_execute');
  assert.doesNotMatch(config.dashboard.ydbQueryHealth.metricSelector, /session_(acquire|create)/);
  // Without cluster and with service="ydb" the chart stays empty (#54).
  assert.deepEqual(
    config.dashboard.ydbStorage.queries,
    ['used_bytes', 'limit_bytes'].map(
      name =>
        `{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__ydb__", name="resources.storage.${name}", database.serverless="zvenfit-estetika-leads"}`,
    ),
  );
  assert.deepEqual(
    dashboard.widgets
      .map(widget => widget.multiSourceChart)
      .find(chart => chart?.title === config.dashboard.ydbStorage.title)
      .targets.map(target => target.query),
    config.dashboard.ydbStorage.queries,
  );
  assert.match(config.dashboard.rateLimitAndRetryTrigger.queries[0], /rate_limit_errors_5m/);
  assert.match(config.dashboard.rateLimitAndRetryTrigger.queries[0], /rate_limited_5m/);
  assert.match(config.dashboard.rateLimitAndRetryTrigger.queries[1], /a1sc2t1ro4alukatrf99/);
  assert.equal(
    config.dashboard.metricsExporterFailures.source,
    'zvenfit_estetika_monium_metrics_failures_5m',
  );
  assert.deepEqual(config.dashboard.nativeJson, {
    artifact: 'scripts/monitoring.dashboard.json',
    scope: 'dashboard-only',
    workflow: 'settings-json-export-import',
  });
  assert.deepEqual(config.dashboard.ydbStorage.layout, {
    widthColumns: 18,
    heightRows: 8,
  });
});

test('dashboard quick links open canonical INFO and ERROR logs for the last hour', () => {
  assert.equal(config.dashboard.quickLogAccess.title, 'Быстрый доступ к логам');
  assert.equal(config.dashboard.quickLogAccess.position, 'top');
  assert.deepEqual(config.dashboard.quickLogAccess.layout, {
    widthColumns: 36,
    heightRows: 2,
  });
  assert.deepEqual(
    config.dashboard.quickLogAccess.links.map(link => [link.label, link.level]),
    [
      ['INFO за час', 'INFO'],
      ['ERROR за час', 'ERROR'],
    ],
  );

  const queryTokens = new Set();
  for (const link of config.dashboard.quickLogAccess.links) {
    assert.equal(link.window, '1h');
    const url = new URL(link.url);
    assert.equal(url.hostname, 'monium.yandex.cloud');
    assert.equal(url.pathname, `/projects/${config.project}/logs`);
    assert.equal(url.searchParams.get('from'), 'now-1h');
    assert.equal(url.searchParams.get('to'), 'now');
    assert.equal(url.searchParams.get('tab'), 'logs');
    assert.ok(url.searchParams.get('queries'));
    queryTokens.add(url.searchParams.get('queries'));
    assert.match(docs, new RegExp(link.label));
  }
  assert.equal(queryTokens.size, 2, 'INFO and ERROR must use different encoded selectors');
});

// «Состояние production» must list every production alert of Estetika and nothing else
// (requested in zvenfit/zvenfit-frontend#145).
// The selector is parsed into `label = "value"` filters: exactly labels.application,
// labels.environment, labels.service and id, each once. The id allowlist bounds the zone and is
// compared with config.alerts as a set, so a foreign ID (the club's `zvenfit_…`), a missing or
// duplicate alert, an extra filter (`id =~ …`) or a missing one fails. Live exports from the Monium
// JSON editor also carry `alertList.widgetScope: "projectId"` and an outer `widget: "alertList"`
// (the exports of 08.12 and 09.12 had them, and on 09.12 the zone showed 15 Estetika tiles only),
// so their presence is allowed, but when present they must agree with the widget. All tiles stay on
// one page (`pageSize` from config) and a multi-alert stays one tile (`groupMultiAlert`).
const statusZoneExpectedIds = () => config.alerts.map(alert => `${config.project}_${alert.id}`);
const statusZoneScope = {
  'labels.application': 'zvenfit-estetika-frontend',
  'labels.environment': 'production',
  'labels.service': 'zvenfit-estetika-telegram-lead',
};

function statusZoneFilters(selectors) {
  const body = /^\{(.*)\}$/s.exec(selectors.trim())?.[1];
  assert.ok(body, `status zone selector is not a {…} filter list: ${selectors}`);
  const filters = new Map();
  for (const part of body.split(',')) {
    const filter = /^\s*([\w.]+)\s*=\s*"([^"]*)"\s*$/.exec(part);
    assert.ok(filter, `status zone selector has an unsupported filter: ${part.trim()}`);
    assert.ok(!filters.has(filter[1]), `status zone selector repeats the ${filter[1]} filter`);
    filters.set(filter[1], filter[2]);
  }
  return filters;
}

function assertStatusZoneMatchesConfig(selectors) {
  const { id, ...scope } = Object.fromEntries(statusZoneFilters(selectors));
  assert.deepEqual(scope, statusZoneScope);
  for (const alert of config.alerts) {
    const labels = Object.keys(scope).map(key => alert.labels[key.slice('labels.'.length)]);
    assert.deepEqual(labels, Object.values(scope), `${alert.id} labels hide it from the status zone`);
  }
  assert.ok(id !== undefined, 'status zone selector has no id filter');
  const ids = id.split('|');
  assert.equal(new Set(ids).size, ids.length, 'status zone allowlist has duplicate alert IDs');
  assert.deepEqual([...ids].sort(), statusZoneExpectedIds().sort());
}

function assertStatusZoneWidget(widget) {
  const { alertList } = widget;
  if ('widget' in widget) assert.equal(widget.widget, 'alertList', 'status zone outer widget type is not alertList');
  assert.equal(alertList.projectId, config.project, 'status zone widget reads another project');
  if ('widgetScope' in alertList) assert.equal(alertList.widgetScope, 'projectId');
  assert.equal(alertList.pageSize, config.dashboard.alertOverview.pageSize, 'status zone tiles do not fit one page');
  assert.ok(alertList.pageSize >= config.alerts.length);
  assert.equal(alertList.groupMultiAlert, true, 'status zone splits multi-alerts into tiles');
  assert.deepEqual(
    { groupByLabels: alertList.groupByLabels, allLabelsGrouping: alertList.allLabelsGrouping },
    { groupByLabels: [], allLabelsGrouping: false },
    'status zone groups tiles by labels',
  );
  assertStatusZoneMatchesConfig(alertList.selectors);
}

test('status zone widget check accepts the live export fields and rejects inconsistent ones', () => {
  const base = dashboard.widgets.find(widget => widget.alertList);
  const variant = mutate => {
    const copy = structuredClone(base);
    mutate(copy);
    return copy;
  };
  assertStatusZoneWidget(
    variant(widget => {
      widget.widget = 'alertList';
      widget.alertList.widgetScope = 'projectId';
    }),
  );
  assertStatusZoneWidget(
    variant(widget => {
      delete widget.widget;
      delete widget.alertList.widgetScope;
    }),
  );
  for (const [name, invalid] of Object.entries({
    'outer widget text': variant(widget => (widget.widget = 'text')),
    'another project': variant(widget => (widget.alertList.projectId = 'folder__another')),
    'no project': variant(widget => delete widget.alertList.projectId),
    'another widgetScope': variant(widget => (widget.alertList.widgetScope = 'folderId')),
    'pageSize 1': variant(widget => (widget.alertList.pageSize = 1)),
    'groupMultiAlert off': variant(widget => (widget.alertList.groupMultiAlert = false)),
    'grouped by labels': variant(widget => (widget.alertList.groupByLabels = ['labels.service'])),
  })) {
    assert.throws(() => assertStatusZoneWidget(invalid), assert.AssertionError, name);
  }
});

test('status zone check rejects foreign, missing or duplicate alert IDs and extra filters', () => {
  const expected = statusZoneExpectedIds();
  const scope = Object.entries(statusZoneScope)
    .map(([label, value]) => `${label} = "${value}"`)
    .join(', ');
  const selectors = (ids, extra = '') => `{${scope}, id = "${ids.join('|')}"${extra}}`;

  assertStatusZoneMatchesConfig(selectors([...expected].reverse()));
  assertStatusZoneMatchesConfig(selectors(expected).replace(/\s*=\s*/g, '='));
  for (const [name, invalid] of Object.entries({
    'foreign club ID': selectors([...expected, `${config.project}_zvenfit_retry_worker_heartbeat`]),
    'club ID instead of an Estetika ID': selectors([
      ...expected.slice(1),
      `${config.project}_zvenfit_lead_storage_errors`,
    ]),
    'missing ID': selectors(expected.slice(1)),
    'duplicate ID': selectors([...expected, expected[0]]),
    'extra id =~ filter': selectors(expected, ', id =~ ".*"'),
    'another application': selectors(expected).replace('zvenfit-estetika-frontend', 'zvenfit-frontend'),
    'no labels.service filter': selectors(expected).replace(', labels.service = "zvenfit-estetika-telegram-lead"', ''),
    'no id filter': `{${scope}}`,
  })) {
    assert.throws(() => assertStatusZoneMatchesConfig(invalid), assert.AssertionError, name);
  }
});

test('native Monium JSON mirrors the reviewed desired dashboard layout', () => {
  assert.equal(dashboard.title, config.dashboard.title);
  assert.equal(dashboard.name, config.dashboard.id);
  assert.equal(dashboard.widgets.length, 15);

  const quickWidget = dashboard.widgets[0];
  assert.equal(quickWidget.widget, 'text');
  assert.deepEqual(quickWidget.position, { x: '0', y: '0', w: '36', h: '2' });
  for (const link of config.dashboard.quickLogAccess.links) {
    assert.match(quickWidget.text.text, new RegExp(link.label));
    assert.ok(quickWidget.text.text.includes(link.url));
  }

  const guideWidget = dashboard.widgets[1];
  assert.equal(guideWidget.widget, 'text');
  assert.deepEqual(guideWidget.position, { x: '0', y: '2', w: '36', h: '5' });
  assert.match(guideWidget.text.text, new RegExp(config.dashboard.readingGuide.title));
  for (const step of config.dashboard.readingGuide.steps) {
    assert.ok(guideWidget.text.text.includes(step));
  }
  assert.ok(guideWidget.text.text.includes(config.dashboard.readingGuide.note));

  for (const [index, widget] of dashboard.widgets.entries()) {
    const bodies = ['text', 'title', 'alertList', 'multiSourceChart'].filter(key => key in widget);
    assert.equal(bodies.length, 1, `widget ${index} has bodies: ${bodies.join(', ') || 'none'}`);
    if ('widget' in widget) assert.equal(widget.widget, bodies[0], `widget ${index} type differs from its body`);
  }
  const alertListWidgets = dashboard.widgets.filter(widget => widget.alertList);
  assert.equal(alertListWidgets.length, 1);
  const alertList = alertListWidgets[0];
  assert.equal(alertList.alertList.title, config.dashboard.alertOverview.title);
  assertStatusZoneWidget(alertList);
  assert.deepEqual(alertList.position, { x: '0', y: '7', w: '36', h: '5' });

  const chartWidgets = dashboard.widgets.filter(widget => widget.multiSourceChart);
  assert.equal(chartWidgets.length, 12);
  for (const widget of chartWidgets) {
    assert.equal(widget.widget, 'multiSourceChart');
  }

  const chartQueries = chartWidgets
    .flatMap(widget => widget.multiSourceChart.targets.map(target => target.query));
  for (const query of [
    config.dashboard.runtimeErrors.metricSelector,
    config.dashboard.functionThrottles.metricSelector,
    config.dashboard.functionDurationP95.query,
    config.dashboard.retryWorkerHeartbeat.metricSelector,
    config.dashboard.deliveryErrors.metricSelector,
    ...config.dashboard.telegramQueue.metricSelectors,
    config.dashboard.submissionVolume.query,
    config.dashboard.ydbQueryHealth.metricSelector,
    config.dashboard.logPipelineHeartbeat.query,
    ...config.dashboard.ydbStorage.queries,
    ...config.dashboard.rateLimitAndRetryTrigger.queries,
    config.dashboard.metricsExporterFailures.query,
  ]) {
    assert.ok(chartQueries.includes(query), `native dashboard is missing query: ${query}`);
  }

  const storageWidget = dashboard.widgets.find(
    widget => widget.multiSourceChart?.title === config.dashboard.ydbStorage.title,
  );
  assert.deepEqual(storageWidget.position, { x: '18', y: '44', w: '18', h: '8' });
  const finalWidget = dashboard.widgets.at(-1);
  assert.equal(finalWidget.multiSourceChart.title, config.dashboard.metricsExporterFailures.title);
  assert.deepEqual(finalWidget.position, { x: '0', y: '60', w: '36', h: '8' });

  for (let left = 0; left < dashboard.widgets.length; left += 1) {
    const a = Object.fromEntries(
      Object.entries(dashboard.widgets[left].position).map(([key, value]) => [key, Number(value)]),
    );
    for (let right = left + 1; right < dashboard.widgets.length; right += 1) {
      const b = Object.fromEntries(
        Object.entries(dashboard.widgets[right].position).map(([key, value]) => [key, Number(value)]),
      );
      const overlaps = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlaps, false, `dashboard widgets ${left} and ${right} overlap`);
    }
  }

  const serialized = JSON.stringify(dashboard);
  assert.doesNotMatch(serialized, /session_(acquire|create)/);
  assert.doesNotMatch(serialized, /TELEGRAM_BOT_TOKEN|MONIUM_API_KEY|YC_SA_JSON_KEY/);
  assert.doesNotMatch(serialized, /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
});

test('production log source, metric output and provisioning boundary are explicit', () => {
  assert.deepEqual(config.source, {
    cluster: 'default',
    service: 'default',
    labels: {
      'meta.application': 'zvenfit-estetika-frontend',
      'meta.environment': 'production',
      'meta.service': 'zvenfit-estetika-telegram-lead',
    },
    retentionDays: 14,
  });
  assert.deepEqual(config.metricOutput, {
    cluster: 'default',
    service: 'logging_aggregates',
    idLabel: 'name',
  });
  assert.deepEqual(
    {
      logMetrics: config.provisioning.logMetrics,
      alerts: config.provisioning.alerts,
      channels: config.provisioning.notificationChannels,
      dashboard: config.provisioning.dashboard,
    },
    {
      logMetrics: 'manual-console',
      alerts: 'manual-console',
      channels: 'manual-console',
      dashboard: 'native-json-import',
    },
  );
});

test('safe smoke script exercises only synthetic application events', () => {
  for (const event of [
    'submission_storage_error',
    'telegram_delivery_failed_permanently',
    'ydb_retry',
    'ydb_slow_operation',
    'submission_rate_limit_error',
    'submission_blocked',
    'submission_persisted',
  ]) {
    assert.match(smokeScript, new RegExp(`\\b${event}\\b`));
  }
  assert.match(smokeScript, /\\"service\\":\\"\$\{SERVICE_NAME\}\\"/);
  assert.match(smokeScript, /MONITORING_ENVIRONMENT="production"/);
  assert.doesNotMatch(smokeScript, /MONITORING_ENVIRONMENT="\$\{NODE_ENV/);
  assert.match(smokeScript, /RESOURCE_TYPE="serverless\.function"/);
  assert.match(smokeScript, /RESOURCE_ID="zvenfit-estetika-telegram-lead"/);
  assert.match(smokeScript, /--resource-type="\$\{RESOURCE_TYPE\}"/);
  assert.match(smokeScript, /--resource-id="\$\{RESOURCE_ID\}"/);
  assert.match(smokeScript, /\\"synthetic\\":true/);
  assert.doesNotMatch(smokeScript, /retry_worker_completed/);
  assert.doesNotMatch(smokeScript, /TELEGRAM_BOT_TOKEN|telegram_username|phone|utm|\\"name\\"/i);
});
