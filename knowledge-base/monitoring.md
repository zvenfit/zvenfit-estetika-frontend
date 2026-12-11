---
type: decision
title: ZvenFit Estetika production monitoring decisions
updated: 2026-11-16
---

# Production monitoring decisions

## Sources of truth

- Dashboard: https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/dashboards/zvenfit-estetika-production-monitoring
- Native dashboard snapshot: [`scripts/monitoring.dashboard.json`](../scripts/monitoring.dashboard.json).
- Metrics, alerts and notification desired state: [`scripts/monitoring.config.json`](../scripts/monitoring.config.json).
- Operational procedure: [`docs/monitoring.md`](../docs/monitoring.md).

## Alert-list isolation in the shared Monium project

ZvenFit и ZvenFit Estetika используют один Monium project. Проверка 22 августа
2026 года показала, что смешивание алертов было не live drift самих alert rules и
не общей неспособностью Monium фильтровать `alertList`. Причиной была legacy-схема
виджета: `widgetScope: "projectId"` вместе с внешним `widget: "alertList"`
заставляли runtime игнорировать прикладной selector.

Принятое решение:

- сохранить один компактный `alertList`, а не набор отдельных status tiles;
- добавить в selector явный allowlist всех fully-qualified alert ID (сейчас пятнадцати),
  построенный из массива `alerts` в `scripts/monitoring.config.json`;
- сохранить Estetika taxonomy `labels.application`, `labels.environment` и
  `labels.service` как дополнительную защиту и читаемый контекст;
- `widgetScope` и внешний `widget` не запрещены: JSON из редактора содержит оба поля, и
  08.12–09.12 с ними и фильтром `id` зона показывала только алерты Estetika. Критерий —
  результат на панели ([«Статусная зона»](../docs/monitoring.md#статусная-зона));
- проверять контракт тестом: один список, набор ID равен `alerts` конфига, метки alerts
  совпадают с фильтром, поля виджета (`projectId`, `pageSize`, `groupMultiAlert`, внешний
  `widget`) согласованы.

22.08 после применения и перезагрузки live dashboard показал 14 алертов Estetika (все на тот
момент) и 0 алертов основного ZvenFit. Критерий изоляции — все production-алерты Estetika и
только они.

## Metrics-exporter alert

`zfe_monium_metrics_failures` должен оставаться наблюдаемым даже при поломке
direct OTLP path, поэтому он использует независимый log aggregate
`zvenfit_estetika_monium_metrics_failures_5m`.

Принятая семантика alert rule:

- aggregation: `sum`;
- evaluation window: `30m`;
- delay: `5m`;
- `Warning`: результат `> 2`;
- `Alarm`: результат `> 5`.
- уровень карточки `Info`;
- уведомление только по email, без Telegram и повторной отправки.

`max` был недостаточен: ошибки, распределённые по нескольким 5-минутным buckets,
не складывались и могли не достигнуть порога. Сразу после исправления live rule
получил результат `5` и корректно перешёл в `Warning`; это наблюдение относится
к окну проверки 22 августа 2026 года, а не является постоянным статусом сервиса.

## Cloud Function runtime errors

Managed `functions_errors` имеет тип `DGAUGE`. Для сигнала «был хотя бы один упавший
invocation» используется `max` за 5 минут с порогами `>0` / `>0.5`, а не `sum`:
один platform error продолжает давать `Alarm`, но несколько поставленных точек одной
ошибки не выглядят как несколько независимых Request ID. Число invocation можно оценить по
системным Cloud Function logs, но 01.12.2026 системные `REPORT` пришли не для всех вызовов (на
функции клуба), поэтому оценка неполная.

YDB client-preparation failures дополнительно фиксируют `initialization_attempts`.
Это отдельный счётчик от `retry_attempts`, который относится к read-only
query/session retry. Safe error normalization может извлечь только фиксированный
allowlist технических transient-кодов из message/details; произвольный текст ошибки
в structured event по-прежнему не попадает.
Transient YDB driver discovery использует до трёх попыток инициализации с
exponential backoff `250ms` / `500ms`; постоянные ошибки завершаются сразу.

## Retry-worker heartbeat isolation

Критичный `zfe_retry_worker_heartbeat` использует независимый log aggregate
`zvenfit_estetika_retry_worker_log_heartbeat_v2_1m` по записям `retry_worker_completed` функции в
`__serverless-functions__` (`resource_id` production-функции, без `meta.*`).
Direct gauge `zvenfit_estetika_retry_worker_heartbeat` остаётся диагностическим, поэтому
таймаут технического OTLP export больше не может создать ложный критичный сигнал о падении
retry-worker. Прежний агрегат `zvenfit_estetika_retry_worker_log_heartbeat_1m` читал
`service="default"` и оставался пустым. До подтверждения восстановления самого alert (см. «Окончание ручного контроля» в проверке
свежести) предлагается ручная
[проверка свежести](../docs/monitoring.md#проверка-свежести-retry-worker)
([#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51)).

## OTLP lifecycle timeout

С ноября 2026 года collect, export, force flush и shutdown укладываются в один общий
бюджет (default 5 с, диапазон `100–5000` мс), как в клубе после
[zvenfit-frontend#78](https://github.com/zvenfit/zvenfit-frontend/pull/78)
([задача](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/52)). Прежние
независимые timeout стадий позволяли зависшему экспорту удерживать функцию дольше
бюджета. Таймаут логируется как `metrics_export_timeout` с полем `phase`; ошибка
экспорта не меняет результат приёма заявки или прохода retry-worker. В отличие от клуба
бюджет отсчитывается монотонными часами, результат после дедлайна считается таймаутом,
а экспортёр создаётся до начала бюджета. Подробности — в [`docs/monitoring.md`](../docs/monitoring.md).

Реализация: [`otel-transport.ts`](../functions/telegram-lead/src/observability/otel-transport.ts).

## GitHub Actions variable isolation

Production-проверка 22 августа 2026 года выявила отдельный configuration drift:
workflow читал общее `vars.MONIUM_METRICS_TIMEOUT_MS`, а одноимённая
organization-level variable передала в функцию `1000` мс вместо проектного
на тот момент default `3000` мс. Новая версия функции корректно разделяла lifecycle deadlines,
но зафиксировала реальные `metrics_export_timeout` примерно через одну секунду.

Принятое решение:

- workflow читает только проектно-специфичную GitHub Actions variable
  `ZVENFIT_ESTETIKA_MONIUM_METRICS_TIMEOUT_MS` с fallback `5000`;
- в runtime функции значение по-прежнему называется
  `MONIUM_METRICS_TIMEOUT_MS`;
- контрактный тест запрещает возвращать общее `vars.MONIUM_METRICS_TIMEOUT_MS`,
  чтобы organization-level настройка не могла снова молча изменить Estetika;
- после deploy сначала проверяется фактическое значение в логе workflow, затем
  частота новых `metrics_export_timeout`; старое состояние может сохраняться до
  выхода событий из окна `30m` с задержкой `5m`.

## Retry diagnostics and slow-threshold isolation

Успешный повтор YDB должен сохранять безопасную причину сбоя, который привёл к
повтору. SDK completed channel сообщает только исход и счётчик; причина берётся
из соответствующего tracing error channel, включая повторы с нулевым backoff.
Контекст изолируется через AsyncLocalStorage для каждой наблюдаемой операции.

Estetika агрегирует длительность только `query_execute`. Session traces разрешены
для определения фазы ошибки, без session latency metrics, slow-событий и новых алертов.
Отсутствие trace означает `unknown`, а не предположение о session acquire/create.
SQL, параметры, SDK context и текст ошибки не включаются в событие. Числовые YDB
status codes нормализуются отдельно от gRPC codes. Диагностика Telegram различает
ошибку безопасной route probe и ошибку отправки сообщения; это не добавляет
немедленный повтор POST с неоднозначным исходом.

Стандартные `DOMException` от `AbortSignal` имеют legacy-коды `20`/`23`.
Они нормализуются по именам `AbortError`/`TimeoutError`, а не как протокольные
статусы. Это исправляет диагностическое `retriable`, не меняя retry policy.
Локальный тест с установленным SDK также воспроизводит потерю связи ошибок:
`@ydbjs/retry` возвращает `signal.reason` по deadline, а `nice-grpc` при отмене
stream создаёт отдельный `AbortError` без `cause`. Совпадения объектов ошибок
недостаточно: при отмене дополнительно сохраняется снимок активной фазы, принадлежащей
текущей попытке SDK, с явным `phase_source=active_trace`. Без trace остаётся `unknown`.
Read-only повторы ограничены общим временем и backoff; предыдущая причина
сохраняется отдельно от текущей ошибки. Точный контракт — в
[runbook](../docs/monitoring.md#log-metrics).

GitHub Actions variable для slow-log threshold изолирована аналогично OTLP timeout:
`ZVENFIT_ESTETIKA_YDB_SLOW_OPERATION_MS` преобразуется в runtime
`YDB_SLOW_OPERATION_MS`, fallback — `3000` мс. Общее имя больше не читается:
19 сентября источник прежних `1000` мс подтверждён в GitHub Environment `production`.

Desired retention общей Cloud Logging group — 14 дней, чтобы новый двухнедельный
разбор мог опираться на raw logs. Изменение config не применяет облачную настройку
и не восстанавливает уже удалённые записи. Фактическое состояние проверяется отдельно.
Точные поля и процедуры: [runbook](../docs/monitoring.md), состояние внедрения —
[разбор сентября](../docs/monitoring-review-2026-09-18.md#доработка-19-сентября).

## Verification and delivery state

Реализация паритета с upstream #72 отделяет YDB retry от observability и вводит
типизированный deferred-result worker. В desired state три deferred-прохода
за 10 минут дают критический сигнал; успешные retries и slow query получают
только email без повторов.
Desired state содержит 11 log metrics (с #53 — `_v2_1m`) и 15 alerts с изолированным allowlist.
Успешный log heartbeat не публикуется при deferred, неизвестные ошибки сохраняют
runtime-покрытие. Границы решения — [ADR-001](../docs/decisions/001-queue-read-recovery.md).
Runtime-код `93fdf51` развёрнут 26 сентября; 27 сентября подтверждены успешные
deployment jobs и production smoke. [Свидетельства публикаций](#rollout-evidence)
отделены от проверки Monium: применение нового metric/alert, dashboard allowlist,
каналов и live drift пока не подтверждено. Датированные live-наблюдения ниже
относятся к предыдущим версиям; они не доказывают состояние мониторинга после rollout.

Анализ и production-rollout 26 августа 2026 года подтвердили:

- live dashboard: 14 Estetika alerts, 0 ZvenFit alerts;
- live exporter alert за последний час получил три `metrics_export_timeout` и входил в
  `Warning`, хотя direct retry heartbeat оставался равен `1`;
- до синхронизации exporter alert отправлял Telegram и email с повтором каждые 30 минут;
- workflow [#32971698420](https://github.com/zvenfit/zvenfit-estetika-frontend/actions/runs/32971698420)
  успешно развернул функцию с timeout `5000` мс и прошёл production smoke;
- после deploy появился `monium_metrics_export_completed` с `outcome=success` и
  `duration_ms=1054`; новых exporter timeout/error к моменту проверки не было;
- live `zfe_monium_metrics_failures` совпадает с desired state: `sum`, `30m`, delay `5m`,
  thresholds `>2` / `>5`, уровень `Info`, только email, без повторов;
- live `zfe_retry_worker_heartbeat` использует log aggregate по `retry_worker_completed`, `max`,
  окно `5m`, delay `3m`, `No data = Alarm`; проверка вернула `1`, статус `OK`.

Production-rollout 19 сентября 2026 года подтверждён
[workflow #35444306516](https://github.com/zvenfit/zvenfit-estetika-frontend/actions/runs/35444306516)
для commit `20af273`: quality checks, YDB verification и read-only production smoke прошли.
Лог deploy подтверждает `YDB_SLOW_OPERATION_MS=3000` и `MONIUM_METRICS_TIMEOUT_MS=5000`.
Безопасная retry-диагностика и изоляция slow threshold развёрнуты; запись об их
исключительно локальной готовности больше не актуальна.

Сам этот rollout не подтверждал live-retention в 14 дней, новые поля естественного
`ydb_retry`, исправность p95 selector или полное совпадение всех 14 live-правил с Git.
На срезе 19 сентября эти проверки оставались открытыми в
[сентябрьском разборе](../docs/monitoring-review-2026-09-18.md#доработка-19-сентября).

Повторная read-only проверка 24 сентября подтвердила live-retention `1209600s`
(14 дней) и новые поля диагностики естественных `ydb_retry`. При этом фаза
ошибки для восстановленных timeout может оставаться `unknown`; это нельзя
заменять предположением о session acquire/create. Обнаружено расхождение
диагностического `retriable=false` для DOM `TimeoutError` с числовым кодом `23`
с фактически выполненным read-only повтором. Оно не меняет retry policy.
Шесть новых ошибок чтения очереди после rollout подтверждают, что изменение
порогов не устранило задержки YDB. p95 и полная сверка live-конфигурации остаются
открытыми. Даты, количество событий и подтверждения восстановления сохранены
в [разборе 24 сентября](../docs/monitoring-review-2026-09-24.md).

Первоначальные доработки от 25 сентября из PR #27 (`069b804`) развёрнуты в тот же
день: нормализация DOM-кодов, ограниченные повторы чтения и корреляция deadline
с активной фазой. Это подтверждено GitHub Actions при проверке 27 сентября,
а не только фактом merge; [список запусков](#rollout-evidence)
также фиксирует rollout последующей адаптации #72 из ADR-001. Проверка новых
естественных событий и причина длительных production-задержек YDB остаются открытыми.
Сравнение классов сбоев и границы адаптации —
в [разборе 24 сентября](../docs/monitoring-review-2026-09-24.md#адаптация-стратегии-повторов-25-сентября).

### Rollout evidence

Выкладки, на которых держатся выводы выше, были сделаны до первого автоматического
релиза и в GitHub Releases видны только внутри `v0.1.0` (26 сентября 2026 года).
Даты указаны по Москве; для обоих запусков успешны quality checks, YDB verification,
деплой функции и сайта и `smoke-production`.

| Дата | Commit | Изменение | Запуск |
| --- | --- | --- | --- |
| 25.09.2026 | `069b804` | PR #27: нормализация DOM-кодов, ограниченные повторы чтений, диагностика фазы timeout | [Deploy #36074155698](https://github.com/zvenfit/zvenfit-estetika-frontend/actions/runs/36074155698) |
| 26.09.2026 | `93fdf51` | PR #28: восстановление чтений очереди и deferred worker | [Deploy #36234014593](https://github.com/zvenfit/zvenfit-estetika-frontend/actions/runs/36234014593) |

GitHub хранит записи запусков 90 дней, поэтому ссылки перестанут открываться
примерно в конце декабря 2026 года; даты и commits в таблице при этом остаются.
Это подтверждение выкладки кода, а не состояния Monium: применение нового
metric/alert, 15-ID allowlist и INFO/email/no-repeat политик, live drift и
события после rollout здесь не проверялись, workflow не применяет Monium JSON.
Дальнейшие версии — в [GitHub Releases](https://github.com/zvenfit/zvenfit-estetika-frontend/releases).
