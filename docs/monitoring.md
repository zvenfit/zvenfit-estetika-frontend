# Monitoring and alerts

Машиночитаемый desired state находится в
[`scripts/monitoring.config.json`](../scripts/monitoring.config.json). Он описывает десять log
metrics, пятнадцать alerts, два notification channels и компактный production dashboard. Эти
ресурсы относятся только к Estetika и не используют функции, YDB или бакеты `zvenfit-frontend`.

Log metrics, alert rules и channels остаются console-managed: публичные `yc` CLI и Terraform
provider не покрывают полный жизненный цикл этих ресурсов Monium. Dashboard переносится через
нативный JSON settings export/import из
[`scripts/monitoring.dashboard.json`](../scripts/monitoring.dashboard.json). Git хранит точную
проверенную конфигурацию, а read-only drift check сравнивает семантический desired state с
экспортированным live snapshot.

Публичный сайт проверяет отдельный GitHub Actions workflow [Site health](../.github/workflows/site-health.yml).
Он видит заголовки и TLS-сертификат на CDN со стороны посетителя. Настройка уведомлений,
ручной запуск и разбор ошибок описаны в [runbook сайта](setup.md#ежедневная-проверка-сайта).
Выбор канала мониторинга закреплён в [ADR-005](decisions/005-public-site-health.md).

## Taxonomy и источники

| Уровень | Значение |
| --- | --- |
| Monium project | `folder__b1ge1e4iopttj79hfdfm` |
| Application | `zvenfit-estetika-frontend` |
| Environment | `production` |
| Component / log service | `zvenfit-estetika-telegram-lead` |
| Function resource | `zvenfit-estetika-telegram-lead` |
| YDB | `zvenfit-estetika-leads` |
| Retry trigger | `a1sc2t1ro4alukatrf99` |
| Raw logs | `cluster="default"`, `service="__serverless-functions__"` (с 24.11.2026; в `service="default"` за 27.10–26.11 записей нет, [#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51)), поля приложения в `meta.json_payload`; desired retention 14 дней, фактическое значение не проверено |
| Log metric output | `cluster="default"`, `service="logging_aggregates"` |
| Direct gauges | `cluster="default"`, `service="zvenfit-estetika-frontend"` |

Cloud Function runtime errors приходят из системной серии
`cluster="default"`, `service="__serverless-functions__"`; duration и throttling остаются в
provider-серии `service="serverless-functions"`. Эти источники не взаимозаменяемы.

Pino пишет structured JSON в stdout Cloud Function. Во всех application logs присутствуют
`application`, `environment`, `service`, `event`, уровень и при наличии `request_id`. Логгер
редактирует имя, телефон, Telegram username, IP/rate key, UTM, body, headers, токены и секреты.
Ошибки представлены только безопасными полями `error_type`, `error_code`, `retriable`,
`upstream_status` и `stack_fingerprint`; исходный message и stack в лог не попадают. События
Telegram outbox дополнительно используют безопасные `notification_id`, `notification_kind`,
`attempts` и `outbox_pending`, не раскрывая payload уведомления.

Открыть raw logs:

```text
https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/logs
```

Логи функции приходят в `service="__serverless-functions__"`: записи приложения с меткой
`source="user"`. Платформенные START/END/REPORT и ошибки среды выполнения, по наблюдению на функции
клуба ([zvenfit/zvenfit-frontend#123](https://github.com/zvenfit/zvenfit-frontend/issues/123)),
приходят с `source="system"`; на функции Estetika это не проверялось.
Поля приложения (`application`, `environment`, `service`, `event`, `request_id`, `error_code` и
другие) лежат одной JSON-строкой в `meta.json_payload`, отдельных `meta.*` нет. Имя события
приходит в `message`. Базовый фильтр:

```text
{project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4eo2hs99oj4tv1cn0d8"}
```

`resource_id` здесь — облачный ID production-функции, а не имя из таблицы Taxonomy. Для разбора
инцидента добавьте `message="<событие>"`, `level`, `source` или подстроку в `meta.json_payload`
(`=*"…"`), например `request_id` или `error_code`. Подстрока `meta.json_payload=*"zvenfit-estetika"`
тоже отбирает только Estetika, но не отделяет окружение. 30.11.2026 на живых записях проверен
запрос с `message="retry_worker_completed"` и `meta.json_payload=*"zvenfit-estetika"`: в записях
метка `resource_id="d4eo2hs99oj4tv1cn0d8"`. Селектор с этой меткой не выполнялся.

Log metrics и alerts ниже пока читают `service="default"` и `meta.*`, поэтому их агрегаты
пусты, см. [проверку свежести](#проверка-свежести-retry-worker).

## Log metrics

Дискретные события считаются log-derived metrics. Прямые invocation counters не используются:
одно событие, экспортированное за короткий invocation, могло интерпретироваться Monium как rate и
дать значение больше `1`. Log aggregate с `count` сохраняет настоящую семантику количества и
переживает обработанные приложением ошибки, которые не видны в platform `functions_errors`.

| Metric ID | События / фильтр | Окно |
| --- | --- | --- |
| `zvenfit_estetika_storage_errors_1m` | `submission_storage_error`, `telegram_delivery_retry_error` — домен/outbox | 1m |
| `zvenfit_estetika_telegram_failed_1m` | `telegram_delivery_failed_permanently` | 1m |
| `zvenfit_estetika_ydb_retries_5m` | `ydb_retry` | 5m |
| `zvenfit_estetika_ydb_slow_5m` | `ydb_slow_operation` | 5m |
| `zvenfit_estetika_rate_limit_errors_5m` | `submission_rate_limit_error` | 5m |
| `zvenfit_estetika_rate_limited_5m` | `submission_blocked`, `meta.reason=rate_limit` | 5m |
| `zvenfit_estetika_submissions_5m` | `submission_persisted`, group by `meta.form_type` | 5m |
| `zvenfit_estetika_retry_worker_deferred_1m` | `retry_worker_deferred`, временный отказ чтения очереди | 1m |
| `zvenfit_estetika_retry_worker_log_heartbeat_1m` | `retry_worker_completed`, реальные timer logs | 1m |
| `zvenfit_estetika_monium_metrics_failures_5m` | ошибки init/config/export direct metrics | 5m |

`telegram_delivery_retry_scheduled`, `ydb_operation_completed` и `ydb_operation_failed` остаются
диагностическими log-only событиями. `ydb_operation_completed` содержит полную длительность,
retry count и агрегаты `query_execute_*`, но не SQL, параметры или данные обращения. Alert
`zvenfit_estetika_slow_ydb` реагирует только на медленный `query_execute`. Session traces
(`session_acquire` / `session_create`) используются только для локализации ошибки:
агрегаты `session_*`, отдельные slow-события и графики session latency не добавляются.

Read-only операции `list_telegram_candidates` и `get_telegram_queue_health` выполняют
повторы через YDB adapter в пределах общего бюджета, без ограничения тремя попытками.
Паузы — 500–749 мс, 1000–1499 мс, затем 2000–2999 мс. Каждый повтор создаёт новую
query. Один общий AbortSignal ограничивает получение сессии, query, внутренние
повторы SDK и паузы. Бюджет каждого чтения после подготовки клиента —
`min(2 × YDB_QUERY_TIMEOUT_MS, 20000)` мс; при default Estetika `10000` это 20 секунд.
Таймаут отдельной query остаётся 10 секунд. Если следующая пауза не помещается,
возвращается последняя ошибка. Просроченный результат не принимается даже при
задержке таймера event loop. Исчерпание бюджета отменяет запрос и даёт
`ydb_read_budget_exhausted`. Подготовка клиента имеет собственную retry policy;
20 секунд ограничивают одно чтение, не весь worker. Границы модулей и альтернативы —
[ADR-001](decisions/001-queue-read-recovery.md).

Явные постоянные коды, например `PERMISSION_DENIED`, не повторяются даже через wrapper
с именем `TimeoutError`. `AbortError/ABORT_ERR` от отмены паузы SDK допускает повтор
только в пределах общего бюджета и при отсутствии постоянного протокольного кода.
Запись заявки, события согласия рассылки и transactional outbox, claim/mark уведомления
этим механизмом не повторяются. Log heartbeat — основной paging-сигнал активности retry-worker:
он строится по `retry_worker_completed` и не зависит от direct OTLP exporter. Direct heartbeat
остаётся диагностическим вторым сигналом для разбора расхождений между Cloud Logging и Monium
metrics ingestion. Сейчас log heartbeat пуст, см. [проверку свежести](#проверка-свежести-retry-worker).

`ydb_retry` означает успешное восстановление и содержит безопасные поля последней
ошибки, приведшей к повтору: `error_type`, `error_code`, `retry_source=sdk|read_fallback`,
`phase` и, при наличии trace, `failed_phase_duration_ms`. `phase_source=error_trace`
означает точную связь с ошибкой trace; `active_trace` — снимок активной фазы при отмене,
когда SDK вернул deadline раньше завершения RPC. Это длительность до снимка, а не
до завершения RPC. Фазы принадлежат попыткам SDK: вложенный retry получения credentials
не удаляет внешнюю фазу, поздняя отмена старой попытки не описывает следующую.
Общая `duration_ms` включает повторы; `query_execute_*` описывают только ExecuteQuery.
Без соответствующего trace используется `phase=unknown`; отсутствие ExecuteQuery
само по себе не назначает session-фазу. Эти поля доступны также в `ydb_operation_failed`.
Событие `ydb_retry` остаётся одним на восстановленную операцию; `retry_attempts`
считает начатые повторы, а не ожидание backoff.

В `ydb_operation_failed.prior_error` сохраняются только безопасные диагностические
поля предыдущей прикладной ошибки, снятые до backoff; если её нет — последнего повтора
SDK. Текущая ошибка остаётся в верхних полях. При отмене во время backoff исходная
ошибка также сохраняется в `cause` только в памяти: это не позволяет превратить
неизвестный сбой в известный timeout. Перед началом следующей query `cause`
сбрасывается, а безопасный `prior_error` остаётся. При отмене в backoff `phase`
остаётся `unknown`, trace предыдущего RPC находится в `prior_error.phase`;
в селекторах используйте полный путь поля.
`prior_error.retry_source` обозначает механизм, назначивший повтор, и может быть
`read_fallback` при `retry_attempts=0`, если бюджет закончился до старта повтора.
Неудачная операция не пишет
`ydb_retry`: явно временный отказ чтения учитывается deferred/heartbeat alerts,
неизвестная или постоянная ошибка — runtime alert. Для сравнения со старыми
двойными таймаутами используйте также `prior_error.error_code`, `phase` и число попыток:
общий бюджет включает backoff, поэтому может завершить вторую query раньше её
собственного deadline. Новое имя ошибки не доказывает новый инцидент или его устранение.
Числовые статусы YDB/gRPC сохраняются как технические коды без SQL, параметров и issues.

Для Telegram поле `telegram_phase=route_probe|send_message` различает проверку маршрута
и отправку. Неоднозначный таймаут POST не вызывает немедленную отправку по другому
маршруту; следующая попытка по-прежнему выполняется через transactional outbox.

Порог slow-события в runtime — `YDB_SLOW_OPERATION_MS`, default `3000` мс.
CI читает только `vars.ZVENFIT_ESTETIKA_YDB_SLOW_OPERATION_MS`, чтобы общая переменная
Environment/organization не меняла настройку Estetika. Desired Warning остаётся `>1.5`
(два события за 10 минут), Alarm — `>2.5`; синхронизация live rule выполняется отдельно
от deploy функции. Изменение порога не является исправлением таймаутов чтения YDB.

Общая группа `default` (`e23fnr42117phjg4r2oe`) должна хранить 14 дней логов в паритете
с upstream. Проверка: `yc logging group get --id e23fnr42117phjg4r2oe --format json`;
ожидается `retention_period=1209600s`. Она содержит источники обоих проектов, поэтому
изменение её политики действует на всю группу. Уже удалённые записи не восстанавливаются.
Изменение `source.retentionDays` в Git само по себе не меняет retention в облаке.

## Direct gauges

Direct OTLP включается `MONIUM_METRICS_ENABLED=true`. Функция использует cumulative gauges и
добавляет ко всем точкам полный набор labels:

```text
application="zvenfit-estetika-frontend"
environment="production"
component="zvenfit-estetika-telegram-lead"
resource_id="zvenfit-estetika-telegram-lead"
```

Timer после успешного retry pass и чтения YDB экспортирует диагностические gauges:

- `zvenfit_estetika_retry_worker_heartbeat=1`;
- `zvenfit_estetika_telegram_pending_notifications` — текущее число уведомлений в transactional outbox;
- `zvenfit_estetika_telegram_pending_submissions` — временный legacy alias того же значения на один
  rollout, чтобы старый live dashboard не потерял очередь;
- `zvenfit_estetika_telegram_oldest_pending_age_seconds` — возраст старейшей записи.

Явный ноль очереди экспортируется настоящей cumulative-точкой. Если retry pass, чтение YDB или
экспорт не завершились, direct heartbeat не записывается, но отказ OTLP сам по себе больше не
ломает критичный heartbeat alert. Ошибка OTLP безопасно логируется как
`monium_metrics_init_error` или `monium_metrics_export_error` и не меняет результат приёма заявки.
Успешный flush пишет диагностическое `monium_metrics_export_completed` с `outcome=success` и
`duration_ms`; сбой пишет `WARN` с `outcome=failure`, `duration_ms`, безопасными `error_type` и
`error_code`. Каждый этап OTLP lifecycle — collect, export, force flush и shutdown — получает
собственный deadline 5 секунд по умолчанию, жёстко ограниченный диапазоном `100–5000` мс.
Последовательные этапы не расходуют один общий таймер, поэтому нормальный медленный export не
превращается в ложный `metrics_flush_timeout`, а зависший cleanup остаётся ограничен по времени.

Эти ошибки вместе с `monium_metrics_misconfigured` считаются независимым log aggregate
`zvenfit_estetika_monium_metrics_failures_5m`: он остаётся видимым при поломке самого direct OTLP
path. Alert суммирует 5-минутные счётчики за последние 30 минут: три ошибки за 30 минут дают
`Warning`, шесть — `Alarm`. Поэтому распределённые по разным buckets сбои больше не скрываются
агрегацией `max`. Задержка вычисления равна 5 минутам и совпадает с окном исходной log metric,
чтобы поздняя поставка точки не меняла уже вычисленное состояние. Это непейджинговый технический
alert уровня `Info`: он отправляет одно email-уведомление без Telegram и без повторов.

## Notification channels

В Monium создаются два независимых канала:

- `zvenfit_estetika_telegram_alerts` — **ZvenFit Estetika · production · Telegram**, со screenshot;
- `zvenfit_estetika_email_alerts` — **ZvenFit Estetika · production · Email**.

По умолчанию оба канала подключаются к alerts доступности и доставки. Уведомления отправляются
при переходах `ALARM`, `WARNING` и `OK`, повтор активного состояния — каждые 30 минут.
Диагностические `zvenfit_estetika_ydb_retries` и `zvenfit_estetika_slow_ydb` имеют
уровень INFO: только email без повторной отправки. `zfe_monium_metrics_failures`
также использует только email без повторов (`0s`, «Никогда» в UI).
Повторные deferred-проходы, storage errors, отсутствие heartbeat, backlog,
окончательные сбои доставки и неизвестные runtime failures сохраняют paging-политику.

## Alerts

| Alert ID | Сигнал | Warning / Alarm | No data |
| --- | --- | --- | --- |
| `zvenfit_estetika_storage_errors` | log count ошибок доменных записей/outbox | `>0` / `>0.5` | OK |
| `zfe_permanent_telegram_failures` | log count окончательных сбоев Telegram | `>0` / `>0.5` | OK |
| `zvenfit_estetika_ydb_retries` | log count YDB retries | `>4.5` / `>5.5` | OK |
| `zvenfit_estetika_slow_ydb` | log count медленных YDB операций | `>1.5` / `>2.5` | OK |
| `zvenfit_estetika_rate_limited` | log count блокировок | `>0` / `>5` | OK |
| `zvenfit_estetika_submission_volume` | log count lead + newsletter | `>10` / `>20` | OK |
| `zvenfit_estetika_rate_limit_health` | log count fail-open ошибок | `>0` / `>2` | OK |
| `zfe_monium_metrics_failures` | сумма 5m log count сбоев exporter за 30m; email only, no repeat | `>2` / `>5` | OK |
| `zfe_retry_worker_deferred` | sum отложенных проходов за 10m | `>2` / `>2.5` | OK |
| `zfe_retry_worker_heartbeat` | log aggregate `retry_worker_completed`, max | `<0.9` / `<0.5` | ALARM |
| `zvenfit_estetika_telegram_backlog` | direct oldest pending age | `>600` / `>1800` | OK |
| `zfe_function_runtime_errors` | Cloud Functions `functions_errors` | `>0` / `>0.5` | OK |
| `zvenfit_estetika_function_throttles` | Cloud Functions `functions_throttles` | `>0` / `>0.5` | OK |
| `zfe_retry_trigger_errors` | trigger access/runtime errors | `>0` / `>0.5` | OK |
| `zvenfit_estetika_ydb_storage_usage` | `(used_bytes / limit_bytes) * 100` | `>=70` / `>=85` | WARNING |

Managed `functions_errors` — это `DGAUGE`, а не дискретный log count. Runtime-error alert
использует `max` за окно 5 минут: одна ошибка по-прежнему немедленно даёт `Alarm`, но повторные
точки одной platform-серии не складываются в вводящий в заблуждение псевдосчётчик invocation.
Точное число упавших запусков подтверждается по системным `ERROR ... RequestID` в raw logs.

Префикс `zfe_` используется только для технических ID, которые вместе с обязательным
префиксом проекта Monium иначе превысили бы лимит в 64 символа. Полные display name и
таксономия `zvenfit-estetika-*` при этом не сокращаются.

Log aggregate alerts используют delay `3m`, чтобы дождаться поставки логов; exporter alert
с 5-минутными buckets использует `5m`. Direct gauges и platform metrics используют `30s`.
Для `zvenfit_estetika_slow_ydb` учитывается только
`ExecuteQuery` дольше 3 секунд; инициализация YDB-клиента, получение и создание сессии исключены
из slow-query paging-сигнала. Ошибка подготовки клиента пишет отдельные
`phase=client_preparation` и `initialization_attempts`; `retry_attempts` остаётся счётчиком
повторов read-only query/session path и не смешивается с инициализацией driver.
Transient discovery-сбой при подготовке driver допускает до трёх попыток с
exponential backoff `250ms` / `500ms`; постоянные ошибки не повторяются.
Единичное превышение остаётся диагностикой, `Warning` требует минимум два превышения за 10 минут,
а `Alarm` — минимум три. Backlog предупреждает после 10
минут и алармит после 30. Только исчезновение log-derived retry heartbeat считается `Alarm`; отсутствие
storage metrics считается `Warning`, остальные no-data состояния — `OK`.

### Повторные отложенные проходы

YDB adapter переводит в `QueueReadUnavailableError` только доказанный transient-код,
DOM `TimeoutError` или собственный deadline без неизвестной причины. Обычный
`ClientError`, generic `TimeoutError`, текст ошибки и постоянные коды не дают
основания для deferred. При отмене в backoff неизвестная причина остаётся runtime
failure. Классификация для deferred строже разрешения попробовать SELECT снова.

Timer пишет `retry_worker_deferred` и возвращает `{deferred: true, stage}`;
`stage=delivery` означает сбой выборки до доставки, `queue_health` — сбой последующего
чтения состояния. Успешный heartbeat и queue gauges не публикуются. Уже сохранённая
доставка не откатывается и не отправляется заново из-за отказа health. Доменные
записи, состояния согласий рассылки, lease и delivery token не меняются от чтения.
HTTP storage failures по-прежнему возвращают 503; ошибки обработки отдельной записи
outbox сохраняют `telegram_delivery_retry_error` и критический storage alert.

Алерт `zfe_retry_worker_deferred`: count за 1 минуту, `sum > 2.5` за 10 минут,
delay 3 минуты, `No data = OK`, CRITICAL, Telegram/email. Три прохода в окне,
не обязательно подряд, дают Alarm; один-два остаются логами. Warning `>2` при
целочисленном count достигается одновременно с Alarm. Полная остановка дополнительно
покрывается log heartbeat (`5m`, delay `3m`, `No data = ALARM`); сейчас его агрегат пуст, см.
[проверку свежести](#проверка-свежести-retry-worker). Backlog с `No data = OK`
не заменяет эти сигналы, если health невозможно прочитать.

Deferred-result успешен на уровне платформы: восстановление ожидается на следующем
минутном timer, а не через настроенные повторы неуспешного invocation через 30 секунд.
Уведомление по deferred alert учитывает задержку поставки логов и не мгновенно.

### Согласованный rollout и откат

Статус на **27 сентября 2026 года**: runtime-код `93fdf51` уже развёрнут
26 сентября; [GitHub Actions подтверждает деплой и production smoke](../knowledge-base/monitoring.md#rollout-evidence).
Применение нового Monium desired state и порядок его внедрения не подтверждены.
Следующий шаг — сверить live metric/alert, dashboard и каналы, затем проверить
естественные события worker. Повторный деплой функции сам по себе этот пробел не закрывает.

Desired state содержит 10 log metrics и 15 alerts. Сначала создать deferred metric/alert
и включить его в 15-ID dashboard allowlist, проверить каналы и selectors. Затем
развернуть функцию и подтвердить успешные heartbeat, gauges и восстановление worker.
Сверить live INFO/email/no-repeat у retry/slow alerts. До внедрения новый event metric
может быть пустым; это не проверка доставки. JSON в Git сам настройки Monium не меняет.

При откате вернуть предыдущую версию функции; runtime, storage, heartbeat и backlog
продолжают покрывать отказы. Deferred metric можно оставить пустой (`No data = OK`).
Первопричина длинных YDB-задержек, p95 и live drift проверяются отдельно.

## Dashboard

Desired dashboard: **ZvenFit Estetika · production**,
ID `zvenfit-estetika-production-monitoring`.

```text
https://monium.yandex.cloud/projects/folder__b1ge1e4iopttj79hfdfm/dashboards/zvenfit-estetika-production-monitoring
```

Он содержит:

1. полноширинную строку **Быстрый доступ к логам**: канонические `INFO за час` и `ERROR за час`
   links с готовой Estetika taxonomy и диапазоном `now-1h` → `now`. Ссылки ведут на
   `service="default"` и `meta.*`, поэтому сейчас выборка пустая; рабочие селекторы — в
   разделе [Taxonomy и источники](#taxonomy-и-источники);
2. полноширинную памятку **Как читать дашборд** с порядком разбора потока
   Cloud Function → YDB/outbox → Telegram → retry-worker;
3. компактный `alertList` с явным allowlist полных ID всех Estetika alerts; legacy-поля
   `widgetScope: "projectId"` и внешний `widget: "alertList"` не используются, потому что
   с ними Monium игнорировал прикладной selector и смешивал alerts shared project;
4. ошибки и ограничения запуска единственной Cloud Function;
5. p95 длительности функции и диагностический direct retry heartbeat;
6. ошибки хранения/outbox и окончательные сбои Telegram;
7. сохранённые обращения с разложением `lead` / `newsletter`;
8. полноширинный размер и возраст Telegram-очереди;
9. YDB retries и медленные `query_execute` рядом с заполнением отдельной
   `zvenfit-estetika-leads`;
10. ошибки rate limiter и retry-trigger рядом с основным log-derived paging heartbeat;
11. независимый log-based график и непейджинговый alert сбоев Monium exporter.

Alert overview и четыре incident-triage графика повторяют operational-путь основной ZvenFit-борды,
но exact single-function selectors не создают ненужные multialerts. Empty error graph при зелёном
alert — нормальное состояние.

Dashboard намеренно не содержит Fitbase, расписание, traffic-function, CDN основного сайта или
бакеты `zvenfit-frontend`. Точные queries и selectors хранятся в конфиге.

## Provisioning и drift

После первого успешного deploy вручную создайте/обновите ресурсы в таком порядке:

1. девять log metrics;
2. Telegram и email channels;
3. четырнадцать alerts и общую notification policy;
4. импортировать `scripts/monitoring.dashboard.json` через Dashboard → Settings → JSON → Apply.

Нативный JSON содержит пятнадцать widgets: строку быстрых ссылок, памятку **Как читать дашборд**,
компактный alert-list с allowlist четырнадцати alert ID и двенадцать operational charts. После ручной правки live dashboard экспортируйте
его тем же экраном обратно в этот файл и запустите
`npm run test:monitoring`. Artifact предназначен только для dashboard import/export: log metrics,
alerts, channels и read-only drift snapshot у него отдельные контракты.

Затем экспортируйте live metadata в JSON с массивами `logMetrics`, `alerts`,
`notificationChannels`, объектами `notificationPolicy` и `dashboard`. Сравнение read-only и ничего
не меняет в Monium:

```bash
npm run check:monitoring-drift -- --snapshot /path/to/monium-live.json
```

Exit code `0` означает совпадение, `1` — drift, `2` — неверный input. Проверяются IDs,
display names, selectors, thresholds, delay/no-data, labels, channels, policy и dashboard. При
расхождении `notificationChannels.recipient` фактический email/chat identity заменяется на
`[redacted]` и не попадает в терминал или CI-log.

## Проверка свежести retry-worker

Retry-worker вызывается таймер-триггером `zvenfit-estetika-telegram-retry`
(`a1sc2t1ro4alukatrf99`) примерно раз в минуту, досылает уведомления из outbox в Telegram и пишет
`retry_worker_completed`. Остановку ловит alert `zfe_retry_worker_heartbeat`
(«ZvenFit Estetika · Retry-worker: нет активности», `No data = Alarm`). Его агрегат
`zvenfit_estetika_retry_worker_log_heartbeat_1m` читает `service="default"` и `meta.*`, поэтому
alert в `Alarm` с `No metrics found by selectors` (наблюдалось 08.11 —
[#36](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/36) — и 30.11.2026) и настоящую
остановку от этого состояния не отличает. Мьют этого alert закончился 19.11.2026 00:00 МСК (#36).
До исправления агрегата свежесть проверяется вручную.

Предложение, подтверждает владелец в [#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51):

- **Ответственный:** владелец monitoring, получатель alert-уведомлений и писем GitHub о сбоях
  резерва.
- **Частота:** раз в сутки, пока агрегат heartbeat пуст. Срабатывание heartbeat-alert сейчас
  поводом не служит: он повторяется независимо от состояния worker.
- **Ограничение:** суточная проверка находит только длительную остановку; короткие пропуски
  таймера видны лишь задним числом по логам. Предлагается принять это ограниченное покрытие до
  исправления агрегата.

### Что смотреть

1. **Мьюты.** Monium → Mutes: нет ли активного мьюта на alerts Estetika.
2. **Логи worker.** Raw logs за последний час:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", message="retry_worker_completed", meta.json_payload=*"zvenfit-estetika"}
   ```

   30.11.2026 по 11 записям 17:50–18:00 МСК интервал между ними 32–86 с, в среднем около минуты,
   поэтому в отдельной минуте записи может не быть. Предлагаемый порог: последняя запись не старше
   5 минут, окно для вывода об остановке — не меньше 10 минут.
3. **Прямой heartbeat.** Metrics explorer:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="zvenfit-estetika-frontend", name="zvenfit_estetika_retry_worker_heartbeat", application="zvenfit-estetika-frontend", environment="production", component="zvenfit-estetika-telegram-lead", resource_id="zvenfit-estetika-telegram-lead"}
   ```

   Норма — значение `1` около раза в минуту. Не отличает вызов таймера от вызова резерва.
4. **Таймер.** Консоль: Cloud Functions → Триггеры → `zvenfit-estetika-telegram-retry` →
   Мониторинг. Норма: статус Active, график Read events около `1/60 ≈ 0.017/с` без провалов до
   нуля, на графиках ошибок вызова и DLQ — «Нет данных».
5. **Очередь.** В payload записей из п. 2 поля `outbox_pending` и `oldest_pending_age_seconds`;
   direct gauge `zvenfit_estetika_telegram_oldest_pending_age_seconds` с метками из п. 3. Норма —
   `0`. Растущий возраст при живом worker означает сбой доставки, а не остановку.
6. **Резерв.** GitHub Actions → workflow `Telegram delivery backup`: время и результат последнего
   запуска. Резерв вызывает тот же обработчик тем же `TimerMessage`. Если в минуту записи был
   запуск резерва, запись могла прийти от любого из двух, различить их нельзя; если запуска не
   было — от таймера.

### Пропуск штатного вызова

- **Признак:** в п. 4 нет событий, а записи из п. 2 и точки из п. 3 пропали одновременно.
- **Срок обнаружения:** до следующей ручной проверки, при суточной частоте — до суток. Резерв
  остановку таймера не замечает: он сам досылает очередь и падает, только если после его прохода
  остались `pending` или `failed` или возраст старейшего уведомления больше 900 с. При пустой
  очереди его запуск проходит успешно.
- **Фактический получатель:** никто автоматически; heartbeat-alert сейчас этого не различает.
- **Действие (предложение, согласует владелец):**
  1. Проверить возраст очереди (п. 5). Если ожидающих уведомлений нет, записать окно пропуска и
     дождаться восстановления.
  2. Если уведомления ждут дольше 10 минут, запустить `Telegram delivery backup` вручную:
     **Run workflow** на ветке `main` (job выполняется только с `main`, нужны права на запуск
     workflow и, возможно, одобрение environment `production`). Затем проверить, что очередь
     опустела.
  3. Если пропуск длится дольше 30 минут, проверить статус платформы и обратиться в поддержку
     Yandex Cloud с окном пропуска и ID триггера.
- **Предел покрытия:** пропуски короче интервала ручной проверки обнаруживаются только задним
  числом.

### Пропущенный и упавший запуск резерва

Cron резерва — каждые 5 минут, но GitHub запускает его с задержками. По истории 14.10–30.11.2026
(211 запусков по расписанию) промежуток составлял 1,8–11,6 ч, в среднем 5,3 ч. Резерв —
дополнительное покрытие отдельных запусков, а не непрерывный мониторинг.

- **Пропущенный запуск.**
  - Срок обнаружения: автоматически не обнаруживается; отсутствие запуска в течение нескольких
    часов нормально. Предлагаемый порог для ручной проверки — нет запусков дольше суток.
  - Фактический получатель: никто.
  - Действие: проверить, что workflow не отключён (GitHub отключает расписание после 60 дней без
    активности в репозитории), и запустить его вручную.
  - Предел покрытия: пока запуска нет, резерв не досылает очередь и ничего не проверяет.
- **Упавший запуск (failed run).**
  - Срок обнаружения: письмо GitHub приходит по завершении упавшего запуска; время доставки
    письма не измерялось.
  - Фактический получатель: о запуске по расписанию GitHub пишет тому, кто последним менял cron
    в `.github/workflows/telegram-delivery-backup.yml` (см. `git log` файла), о ручном запуске —
    тому, кто его запустил, если у них включены уведомления Actions. Сейчас это владелец
    monitoring: письма у него включены, оба письма о сбоях 19.11 и 20.11.2026 пришли
    (подтверждено 27.11 в [#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51)).
    Если cron изменит другой человек, получатель сменится.
  - Причина — в `::error::` лога запуска: в этом проходе остались `pending` или `failed`,
    `oldest_pending_age_seconds` больше 900 с (`delivery_needs_attention`), либо ошибка OIDC/IAM,
    вызова функции или формата ответа (`oidc_*`, `iam_*`, `worker_unavailable`, `worker_http_*`,
    `worker_deferred`, `worker_invalid_*`, `worker_response_too_large`, `missing_configuration`,
    `invalid_resource_id`, `invalid_oidc_endpoint`, `backup_failed`). Сбой по `timeout-minutes`
    или runner кода `::error::` не даёт.
  - Действие: открыть лог запуска. При ошибке OIDC/IAM запустить workflow повторно и, если ошибка
    повторится, проверить федерацию и права сервисного аккаунта. При `worker_unavailable` исход
    вызова неизвестен; повторный запуск безопасен для очереди (уведомления берутся под lease), но
    сначала проверить очередь (п. 5). При `delivery_needs_attention` проверить очередь и логи
    доставки.
  - Предел покрытия: письмо описывает только этот запуск, а не состояние очереди между запусками.

### Выполненные проверки

- **19.11 10:21 и 20.11 06:58 МСК, два упавших запуска резерва.** Оба упали примерно за 0,6 с на
  обмене токена GitHub на IAM, функцию не вызывали. По `telegram_outbox` ни одно уведомление в эти
  моменты не ждало отправки; первое уведомление после них создано 20.11 в 14:28. Письма о сбоях
  получены владельцем.
- **30.11.2026, проверка около 17:00–18:30 МСК.**
  - Логи (п. 2), окно ≈29.11 17:00 – 30.11 17:00 МСК: на гистограмме пустых столбцов нет
    (13–16 записей на столбец). Последняя запись 17:00:35 МСК: `resource_id="d4eo2hs99oj4tv1cn0d8"`,
    версия `d4e28buot3k2vqvms0s8`, `outbox_pending=0`, `oldest_pending_age_seconds=0`, `failed=0`.
  - Таймер (п. 4) за сутки: триггер Active, Read events около 0,016–0,022/с без провалов до нуля;
    на графиках ошибок вызова функции и DLQ — «Нет данных».
  - Прямой heartbeat (п. 3) за сутки, усреднение по 3 минуты: одна серия с полным набором меток,
    `min = max = 1`, `sum = 480`, все 480 трёхминутных точек суток. На часовом графике того же
    ряда пустые минуты показаны разрывом, поэтому заполнение пропусков на этих графиках, по
    наблюдению, не включено, и промежутков без точек длиннее 6 минут за сутки не было.
  - Прямой heartbeat за 17:27–18:27 МСК, усреднение по 1 минуте: `min = max = 1`, `sum = 58`;
    около 18:02–18:04 МСК разрыв, две минуты без точек; логи worker за эти минуты не сверялись.
    В 18:18 МСК в этом окне был запуск резерва, по heartbeat он не отличим от таймера.
  - Резерв (п. 6): на момент проверки около 17:00 МСК последний запуск 30.11 07:09 МСК, success;
    следующий — 18:18 МСК, success.
  - Heartbeat-alert приходит в Telegram (групповой чат, Yandex Cloud Notify) с
    `No metrics found by selectors`: значит, на нём нет мьюта, подавляющего Telegram. Страница
    Mutes не открывалась, email-канал не проверялся.

## Безопасная проверка

Smoke всегда пишет `environment=production`, независимо от локального `NODE_ENV`, и явно передаёт
`resource_type=serverless.function` / `resource_id=zvenfit-estetika-telegram-lead`, чтобы записи
совпадали с resource-aware selectors log metrics. Он содержит только синтетические технические
события без заявок и персональных данных. Smoke
намеренно переводит application log alerts в Warning/Alarm, поэтому требует явного подтверждения:

```bash
bash scripts/test-monitoring-alerts.sh --confirm
```

Проверьте доставку в Telegram и email, затем уведомления о возврате в `OK`. Для
`zfe_monium_metrics_failures`, `zvenfit_estetika_ydb_retries` и `zvenfit_estetika_slow_ydb`
ожидается только email без Telegram и повторной отправки. Новый deferred alert
проверяется естественными событиями; синтетический smoke его не генерирует. Runtime,
throttling, trigger, direct gauges и YDB storage проверяются только реальными platform metrics:
намеренно ронять функцию, timer или заполнять production YDB запрещено.

Контракты runtime/config/drift проверяются командами `npm run test:lead-fn` и
`npm run test:monitoring`.
