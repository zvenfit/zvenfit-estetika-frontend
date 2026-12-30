# Monitoring and alerts

Машиночитаемый desired state находится в
[`scripts/monitoring.config.json`](../scripts/monitoring.config.json). Он описывает одиннадцать log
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

Метрики Cloud Functions для запросов в разделе метрик Monium и в alerts лежат в
`cluster="default"`, `service="__serverless-functions__"`
([справочник](https://yandex.cloud/ru/docs/functions/metrics)). Имя `serverless-functions`
встречается в интерфейсе Cloud Functions и при переходе из сервисного дашборда. Совпадение
результатов двух форм для каждого запроса проверяется отдельно:

- графики **Ошибки Cloud Function**, **Cloud Function: ограничения запуска** и
  **Cloud Function: длительность p95** и alert `zfe_function_runtime_errors` — на форме
  справочника. 25.12.2026 за сутки до 17:00 МСК обе метрики, `functions_throttles` и
  `duration_ms_histogram`, непустые; прежнюю форму (`service="serverless-functions"` без
  `cluster`) Обозреватель не выполняет;
- alerts `zvenfit_estetika_function_throttles` и `zfe_retry_trigger_errors` и запрос
  триггера на графике **Rate limiter и retry-trigger: ошибки** — пока на прежней форме,
  их проверка идёт в [#54](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/54).
  Рядов `serverless.triggers.error_per_second` и `serverless.triggers.access_error_per_second`
  за те же сутки нет и на форме справочника.

Метрики YDB лежат в `cluster="default"`, `service="__ydb__"`. На этой форме читает график
**YDB: заполнение хранилища**. Alert `zvenfit_estetika_ydb_storage_usage` остаётся на прежней
(`service="ydb"` без `cluster`) и работает; для графика её Обозреватель не выполняет.

Ноль на графике ограничений подтверждает, что ряд читается, а не то, что alert сработает.
Приёмка p95 — в [#56](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/56).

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
для отбора Estetika не подходит: обе площадки пишут в один проект, а функция трафика клуба пишет
полный URL просмотра, и переход на сайт клуба с `utm_source=zvenfit-estetika` попадает в выборку
(локальная проверка владельца, ревью #64 01.12.2026). Для выгрузки логов production — селектор с
`resource_id` выше. 30.11.2026 на живых записях проверен
запрос с `message="retry_worker_completed"` и `meta.json_payload=*"zvenfit-estetika"`: в записях
метка `resource_id="d4eo2hs99oj4tv1cn0d8"`. 01.12.2026 за сутки до 15:17 МСК первые записи селектора
с этой меткой, `source="user"` и `message="retry_worker_completed"` совпали с подстрокой до
миллисекунд, гистограммы одинаковые; выдачи целиком не сравнивались.

Log metrics ниже, кроме `zvenfit_estetika_retry_worker_log_heartbeat_v2_1m`, пока читают
`service="default"` и `meta.*`, поэтому их агрегаты пусты. Это затрагивает девять alerts,
построенных на `logging_aggregates`: ошибки хранилища и outbox, окончательные сбои Telegram,
повторы и медленные операции YDB, блокировки rate limit, аномальный объём обращений, повторные
сбои чтения очереди, внутренние ошибки rate limiter и сбои экспорта метрик. Heartbeat
retry-worker читает `zvenfit_estetika_retry_worker_log_heartbeat_v2_1m` по записям функции в
`__serverless-functions__`. Пять других правил от этих агрегатов не зависят: ошибки выполнения
и ограничения запуска функции и ошибки retry-trigger читают платформенные метрики, заполнение
хранилища — метрику YDB, рост очереди доставки — прямую метрику worker. Последняя обновляется
только успешным проходом worker, а при отсутствии данных alert остаётся `OK`, поэтому остановку
worker он не покажет. См. [проверку свежести](#проверка-свежести-retry-worker).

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
| `zvenfit_estetika_retry_worker_log_heartbeat_1m` | `retry_worker_completed` через `service="default"` и `meta.*`; пуст, хранится до конца приёмки [#53](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/53), затем удаляется отдельным изменением, если на него не останется ссылок | 1m |
| `zvenfit_estetika_retry_worker_log_heartbeat_v2_1m` | `retry_worker_completed` в `__serverless-functions__`, `source="user"`, `resource_id` production-функции, без группировки | 1m |
| `zvenfit_estetika_monium_metrics_failures_5m` | ошибки init/config/export direct metrics | 5m |

Как читать heartbeat `zvenfit_estetika_retry_worker_log_heartbeat_v2_1m`:
- одиночные пустые минуты и значение `2` (два прохода в минуте) безвредны: alert берёт `max`, а
  `No data` наступает только при пустом окне;
- Alarm при свежем прямом heartbeat — вероятна потеря строк логов, а не остановка: для Alarm хватает
  5 пустых по логам минут подряд (02.12.2026 12:30–15:00 МСК такое окно дало бы 4 ложных Alarm, см.
  [#36](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/36#issuecomment-7379506352)); при остановке пропадают
  оба сигнала;
- резервный workflow вызывает ту же функцию, поэтому его запуск даёт точку и может временно перевести
  alert в `OK` при вставшем таймере; события таймера проверяй отдельно (Read events триггера).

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
он строится по записям `retry_worker_completed` в логах функции
(`zvenfit_estetika_retry_worker_log_heartbeat_v2_1m`) и не зависит от direct OTLP exporter.
Direct heartbeat остаётся диагностическим вторым сигналом для разбора расхождений между доставкой
логов и Monium metrics ingestion, см. [проверку свежести](#проверка-свежести-retry-worker).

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
остаётся `unknown`, trace предыдущего RPC находится в `prior_error.phase`, а если и там
`unknown` — в `sdk_error.phase`;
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

`ydb_operation_failed.sdk_error` ([#67](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/67))
— последняя ошибка, о которой SDK сообщил за операцию: `error_type`, `error_code`, числовой
`status_code` (gRPC, например `14`, или YDB, например `400050`), `phase`, `phase_source`,
`failed_phase_duration_ms` и `retry_source=sdk` (здесь — источник ошибки, даже если повторяло
её наше чтение). В отличие от `prior_error`, где может оказаться наш таймаут или отмена
(`TimeoutError`, `ABORT_ERR`), в `sdk_error` таймаут запроса, бюджет чтения, отмена
(`AbortError`, gRPC `CANCELLED`) и `PRECONDITION_FAILED` — штатный ответ для занятого слота
rate limit — не попадают и более раннюю ошибку не заменяют. Поля нет, если других ошибок не
было, если эта же ошибка завершила операцию и уже описана верхними полями, и при
`phase=client_preparation`. Без `status_code` это не ответ YDB: например, ошибка получения
токена. gRPC `14` бывает и без ответа сервера, если соединение не установлено. `sdk_error`
не обязательно причина отказа: если наверху `phase_source=active_trace`, время вышло во
время этой фазы (сколько она длилась, видно по верхнему `failed_phase_duration_ms`), а
ошибка SDK была раньше.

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
`error_code`. Весь OTLP lifecycle — collect, export, force flush и shutdown — укладывается в один
общий бюджет `MONIUM_METRICS_TIMEOUT_MS`: 5000 мс по умолчанию, допустимый диапазон `100–5000` мс.
Бюджет отсчитывается монотонными часами, поэтому перевод системного времени его не тратит.
Остаток проверяется таймером, а также перед началом export, перед каждым новым соединением,
включая повтор SDK, и по завершении export, force flush и shutdown. Результат, полученный строго
после дедлайна, считается таймаутом, даже если это ошибка SDK или коллектора. Результат ровно
на границе засчитывается как есть. Экспортёр создаётся вместе с транспортом, до начала бюджета:
CA и клиентский сертификат из `OTEL_EXPORTER_OTLP_*` читаются тогда же, а ошибка его создания
пишется как `monium_metrics_init_error`. `duration_ms` тоже считается монотонными часами.
Когда бюджет кончился, лог содержит `error_code=metrics_export_timeout` и `phase` — этап,
на котором это случилось: `collect` или `export` — выгрузка не завершилась; `force_flush` или
`shutdown` — collector уже подтвердил выгрузку, задержалась очистка. Если export сам вернул ошибку
в срок, в лог попадает её код с `phase=export`, даже если после этого зависла очистка.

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
| `zfe_retry_worker_heartbeat` | log aggregate `zvenfit_estetika_retry_worker_log_heartbeat_v2_1m`, max | `<0.9` / `<0.5` | ALARM |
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
покрывается log heartbeat (`5m`, delay `3m`, `No data = ALARM`), см.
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

На 27.09 desired state содержал 10 log metrics и 15 alerts. Сначала создать deferred metric/alert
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
3. компактный `alertList` с явным allowlist полных ID всех Estetika alerts (критерий, правка и
   проверка — [Статусная зона](#статусная-зона));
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

### Статусная зона

Критерий: на рабочей панели в «Состоянии production» показаны все production-алерты Эстетики
и только они, на одной странице (`pageSize` 100); `groupMultiAlert: true`, как у основного
сайта (мультиалертов у Эстетики сейчас нет). Набор задаёт фильтр `id` виджета вместе с
`labels.application`, `labels.environment` и `labels.service`; тест сверяет набор ID с `alerts` в
`scripts/monitoring.config.json` как множество. Статус плитки (`OK`, `Alarm`, заглушена) для
критерия не важен. 09.12 на панели: 15 плиток «ZvenFit Estetika · …», легенда «15».

Когда в конфиге меняется состав ID (alert добавлен, удалён или заменён другим `id`), в той же
ветке меняются фильтр `id` в `scripts/monitoring.dashboard.json`, строка таблицы
[Alerts](#alerts), число alerts (сейчас 15) в `scripts/__tests__/monitoring-config.test.cjs` и
`scripts/__tests__/monitoring-drift.test.cjs`, а для нового log aggregate — ещё число
`logMetrics` (сейчас 11) в `monitoring-drift.test.cjs`. Числа прописью меняются там же:
вступление этого файла, [Taxonomy и источники](#taxonomy-и-источники),
[Provisioning и drift](#provisioning-и-drift) и `knowledge-base/monitoring.md`. Метки
`application`, `environment` и `service` у alert — как в фильтре виджета, иначе плитки не будет
и с ID в фильтре; тест сверяет их с конфигом. Панель правят, когда alert уже создан в Monium с
ID `<project>_<alert id>`, иначе плитки не будет. Ветку сливают после п. 5. Если alert убирают
или меняют ему ID, старое правило (и его log aggregate, если ветка убирает и его) удалить в Monium
только после приёмки — п. 4 и п. 5 пройдены, ветка слита: экспорт панели хранит только фильтр, и
откат панели не вернёт плитку удалённого правила. До удаления старое правило шлёт уведомления,
хотя плитки у него уже нет; при замене ID одно событие может прийти от обоих правил. Если меняется
только `displayName`, фильтр прежний: правка панели не нужна, по п. 4 проверяется название плитки.

JSON из редактора содержит `alertList.widgetScope: "projectId"` и внешний `widget: "alertList"`.
По разбору 22.08
([Alert-list isolation](../knowledge-base/monitoring.md#alert-list-isolation-in-the-shared-monium-project))
с ними Monium игнорировал прикладной selector, когда фильтра `id` ещё не было. 08.12 и 09.12 с
обоими полями и фильтром `id` статусная зона показывала только алерты Эстетики. Поэтому
проверяется результат на панели, а не наличие полей; тест допускает их, если они согласованы с
виджетом.

Рабочую панель одновременно правит один редактор. Перед первым экспортом проверьте
[общую очередь в #120](https://github.com/zvenfit/zvenfit-frontend/issues/120). Если панель
свободна, отметьте там «Эстетика — беру панель». Иначе дождитесь её освобождения. Перечитайте #120 до первого
экспорта: при одновременных отметках панель берёт тот, чья незакрытая отметка о ней стоит первой.
Сразу перед записью сверьте свежий экспорт с ожидаемым состоянием. При неожиданном
отличии остановитесь до сохранения. Отметьте «Эстетика — панель свободна» после проверки п. 5
или после проверки результата отката.

Правка — в редакторе **Настройки → JSON** рабочей панели:

1. Скопировать JSON из редактора как есть и сохранить для отката (`p1.json`). После
   `git fetch origin` сравнить с файлом из `main` без ID порогов — Monium их меняет (09.12 JSON
   отличался от сохранённого 08.12 только двенадцатью ID порогов):

   ```bash
   git show origin/main:scripts/monitoring.dashboard.json > main.json
   f='del(.widgets[].multiSourceChart?.thresholds?.items[]?.id)'
   jq -eS "$f" p1.json > a.json && jq -eS "$f" main.json > b.json && diff a.json b.json; echo "exit=$?"
   ```

   `exit=0` — совпадают, `exit=1` — отличия выше; любой другой код — снимок не прочитан (пустой файл, не JSON): остановиться, пустой вывод `diff` тогда ничего не значит. Ожидаемый результат — `exit=0`; допустимы только `titleVisibility` у графиков и `textAlignment: null`, если их нет в Git: их добавляет Monium (в экспорте клуба 11.12). Любое другое отличие — не править, diff — в PR этой правки: иначе оно
   молча попадёт в Git с JSON п. 5.
2. В редакторе изменить только строку `selectors` виджета `alertList`: добавить или убрать
   полный ID `<project>_<alert id>` в фильтре `id`. Git-версию целиком для этой правки не
   вставлять: 08.12 вставка подготовленного файла дала во встроенном diff ещё ID порогов и
   `titleVisibility`.
3. **Встроенный diff** — ровно одна изменённая строка, затем **Применить** и **Сохранить**
   (дискета на панели): 07.12 правка панели основного сайта сохранилась только после неё.
   Больше одной строки — не применять, закрыть редактор.
4. Перезагрузить рабочую панель: проверяется сохранённая версия, а не черновик после
   **Применить**. В «Состоянии production» выписать ожидаемые ID из конфига и открывать
   плитки по одной. ID в адресе страницы алерта (`…/alerts/<project>_<alert id>/view`)
   вычеркнуть из списка, название сверить с его `displayName` («ZvenFit Estetika · …»). ID,
   которого нет в списке или который уже вычеркнут, и остаток в списке после последней плитки
   — правка не принята, откат. Префикса мало: ID Эстетики начинаются с `zfe_` и
   `zvenfit_estetika_`, ID основного сайта — с `zvenfit_`.
5. Повторно скопировать JSON (`p2.json`) и сравнить с `p1.json` той же командой
   (`p2.json` вместо `main.json`): ожидаема только строка `selectors`.
   Любое другое отличие (запрос или поле другого виджета, поле `alertList` кроме `selectors`,
   верхний уровень JSON) п. 4 не видит — разобрать до коммита, панель целиком не откатывать:
   согласованная параллельная правка (есть в PR или issue) — оставить и указать в PR;
   ошибочная — вернуть изменённое поле к значению из `p1.json` (во встроенном diff только эти
   строки), **Применить**, **Сохранить**, перезагрузить, убедиться, что график виджета строится
   без ошибки запроса, и повторить копирование и сравнение: виджет совпадает с `p1.json` (пустой
   график ошибок — норма и запрос не подтверждает); непонятно чья — не коммитить, diff — в PR
   правки. Затем JSON как есть → `scripts/monitoring.dashboard.json`, проверка на секреты и
   персональные данные, `npm run test:monitoring`.

Для отката после освобождения панели снова возьмите её в #120. До любых изменений сравните
текущий фильтр `selectors` с фильтром в `p2.json` именно той правки, которую откатываете.
Если они различаются, остановитесь до записи и разберите отличие в #120.

Откат — тем же способом. Если старый alert уже удалён в Monium, сначала создать его заново по
записи в `alerts` из конфига до слияния ветки
(`git show origin/main:scripts/monitoring.config.json`; после слияния — `<коммит слияния>^` вместо
`origin/main`): все поля записи, в том числе запрос, функцию, окно, задержку, No data и уровень;
каналы, статусы и повтор — из `notificationChannelIds`, `notificationStatuses` и `repeatMinutes`
записи, если они там есть (у email-only — есть), иначе из `notificationPolicy`; если удалён и его
log aggregate — сначала его, по `logMetrics` того же файла. П. 4 видит только ID и название, поэтому
поля правила сверить с записью; создание правила с ID удалённого не проверялось. Затем вернуть
строку `selectors` из `p1.json` (во встроенном diff одна строка), **Применить**, **Сохранить**,
проверка п. 4 по списку ID из этой строки и `displayName` из того же конфига, а не из текущего:
должны вернуться прежние ID и названия плиток; если в конфиге уже новый alert, после отката его
плитки не будет — новое правило удалить в Monium или оставить с пометкой в PR. Ветку с новым ID
не сливать; если слита — вернуть всё по списку в начале раздела (с числами прописью). Если и после
отката п. 4 не пройден, `p1.json` целиком сразу не загружать: после него соседний график могли
согласованно изменить, и полный импорт вернёт его старый запрос. Сначала свежий JSON из
перезагруженной панели (`p3.json`) сравнить с `p1.json` (обе строки выполнить и в новой сессии
терминала; код завершения — как в п. 1):

```bash
f='del(.widgets[].multiSourceChart?.thresholds?.items[]?.id)'
jq -eS "$f" p1.json > a.json && jq -eS "$f" p3.json > b.json && diff a.json b.json; echo "exit=$?"
```

Каждое отличие разобрать как в п. 5: согласованная параллельная правка (есть в PR или issue) —
оставить; ошибочная — вернуть только это поле к значению из `p1.json` поверх текущей версии (во
встроенном diff только эти строки), **Применить**, **Сохранить**, перезагрузить, повторить
копирование и сравнение (остались только согласованные отличия) и снова п. 4; владельца по diff не
установить — откат остановить, diff в PR правки. `p1.json` целиком по п. 4
[Provisioning и drift](#provisioning-и-drift) — только если в diff нет согласованных правок, а во
встроенном diff перед **Применить** нет других отличий, кроме разобранных ошибочных, ID порогов и
`titleVisibility` (п. 2 этого раздела). Если отличий, кроме согласованных, не осталось, а плитки нет,
причина не в панели: правило в Monium сверить с записью конфига и написать в PR правки.

### Запросы графиков

Запрос графика меняют на рабочей панели по п. 1–3 и 5 раздела [Статусная зона](#статусная-зона)
с теми же правилами очереди в #120: после одобрения ветки и до её слияния. Отличия от того раздела:

- в редакторе меняются только строки `query` графиков из ветки; во встроенном diff и при сравнении
  `p1.json` с `p2.json` их ровно столько же. Для
  [#54](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/54) это две отдельные правки,
  в каждой по две строки: **Cloud Function: ограничения запуска** и
  **Cloud Function: длительность p95**; `used_bytes` и `limit_bytes` графика
  **YDB: заполнение хранилища**;
- вместо п. 4 — перезагрузить панель и сразу скопировать JSON (`p2.json`; в п. 5 сравнить его же,
  заново не копировать). Затем сравнить каждый изменённый график с его новым запросом в
  Обозревателе за то же окно: у ограничений запуска совпадает набор `version_id`, у p95 один ряд,
  у YDB по одному ряду занятого места и лимита.
  Не совпало — откат.

Откат:

1. Взять панель в #120, если она уже освобождена. Скопировать свежий JSON (`p2r.json`) и сравнить
   эти строки `query` с `p2.json`. Если они отличаются, остановиться и разобрать отличие в #120:
   запрос меняли позже.
2. Вернуть только эти строки из `p1.json` (во встроенном diff только они), **Применить**,
   **Сохранить**, перезагрузить.
3. Снова скопировать JSON и сравнить с `p1.json` командой из п. 1 «Статусной зоны» (без ID
   порогов): остаются только согласованные чужие правки.
   После отката правки из #54 её графики снова останутся без данных.

Если ветка ещё не слита, её не сливать. Если уже слита, отдельным PR вернуть эти запросы в
`scripts/monitoring.dashboard.json` и `scripts/monitoring.config.json`, а также их тест и список
форм в
[Taxonomy и источники](#taxonomy-и-источники).

## Provisioning и drift

После первого успешного deploy вручную создайте/обновите ресурсы в таком порядке:

1. одиннадцать log metrics;
2. Telegram и email channels;
3. пятнадцать alerts и общую notification policy;
4. импортировать `scripts/monitoring.dashboard.json` через **Настройки → JSON** рабочей панели:
   вставить файл, **Применить**, затем **Сохранить** (дискета на панели). После восстановления —
   проверка п. 4 из [Статусная зона](#статусная-зона).

Нативный JSON содержит пятнадцать widgets: строку быстрых ссылок, памятку **Как читать дашборд**,
компактный alert-list с allowlist пятнадцати alert ID и двенадцать operational charts. После ручной
правки live dashboard скопируйте JSON из того же экрана как есть в этот файл, сверив его с JSON до
правки (п. 1 и 5 [Статусная зона](#статусная-зона)), и запустите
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
`[redacted]` и не попадает в терминал или CI-log. Для агрегата по записям функции в
`__serverless-functions__` (`zvenfit_estetika_retry_worker_log_heartbeat_v2_1m`) в снимке указывай
`sourceType: "serverless-functions-log"`, `events: ["retry_worker_completed"]` (событие берётся
из `message`, а не из `meta.event`), `selector` дословно из консоли (порядок меток важен) и
`groupBy: []`.

## Проверка свежести retry-worker

Retry-worker вызывается таймер-триггером `zvenfit-estetika-telegram-retry`
(`a1sc2t1ro4alukatrf99`) примерно раз в минуту, досылает уведомления из outbox в Telegram и пишет
`retry_worker_completed`. По замыслу остановку ловит alert `zfe_retry_worker_heartbeat`
(«ZvenFit Estetika · Retry-worker: нет активности», `No data = Alarm`). До
[#53](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/53) его агрегат
`zvenfit_estetika_retry_worker_log_heartbeat_1m` читал `service="default"` и `meta.*`, поэтому
alert стоял в `Alarm` с `No metrics found by selectors` и настоящую остановку не отличал. В
[#53](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/53) alert переключён на агрегат
`zvenfit_estetika_retry_worker_log_heartbeat_v2_1m`, который считает записи функции в `__serverless-functions__`.
До подтверждения восстановления alert (см. [«Окончание ручного контроля»](#окончание-ручного-контроля)) свежесть
предлагается проверять вручную. Ответственный и частота согласуются в
[#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51); предложение — владелец
monitoring, раз в сутки. Суточная проверка находит только длительную остановку, короткие пропуски
таймера видны лишь задним числом по логам.

### Что смотреть

1. **Таймер.** Консоль: Cloud Functions → Триггеры → `zvenfit-estetika-telegram-retry` →
   Мониторинг, окно не больше часа. Норма: статус Active, Read events около `1/60 ≈ 0.017/с` без
   провалов до нуля, на графиках ошибок вызова и DLQ — «Нет данных». События триггера — единственный
   сигнал, который не даёт резерв.
2. **Логи worker.** Raw logs за последний час:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4eo2hs99oj4tv1cn0d8", source="user", message="retry_worker_completed"}
   ```

   `resource_id` — облачный ID production-функции. Записи идут примерно раз в минуту, в отдельной
   минуте записи может не быть. Если функцию пересоздадут, обновить `resource_id` здесь и в базовом
   фильтре раздела [«Taxonomy и источники»](#taxonomy-и-источники), `LEAD_FUNCTION_ID` в
   `.github/workflows/telegram-delivery-backup.yml` и селектор агрегата
   `zvenfit_estetika_retry_worker_log_heartbeat_v2_1m` (консоль, `scripts/monitoring.config.json`,
   `scripts/__tests__/monitoring-config.test.cjs`), иначе alert уйдёт в Alarm.
3. **Прямой heartbeat.** Metrics explorer:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="zvenfit-estetika-frontend", name="zvenfit_estetika_retry_worker_heartbeat", application="zvenfit-estetika-frontend", environment="production", component="zvenfit-estetika-telegram-lead", resource_id="zvenfit-estetika-telegram-lead"}
   ```

   Норма — значение `1` около раза в минуту, отдельные пустые минуты бывают.
4. **Очередь в YDB.** Поля очереди в логах и direct gauge обновляются только успешным проходом
   worker, при остановке они устаревают. Консоль: Managed Service for YDB →
   `zvenfit-estetika-leads` → редактор запросов (нужен доступ на чтение). Имя таблицы — значение
   `YDB_TELEGRAM_OUTBOX_TABLE` production-функции, по умолчанию `telegram_outbox`; другое имя
   подставить внутри обратных кавычек. Запрос только читает:

   ```sql
   SELECT notification_id, status, attempts, last_error, created_at, due_at
   FROM `telegram_outbox` VIEW idx_telegram_outbox_status_created
   WHERE status = 'pending'u OR status = 'sending'u
   ORDER BY created_at
   LIMIT 100;
   ```

   Пустой результат — ждущих уведомлений нет. Время с суффиксом `Z` — UTC (МСК = UTC+3). Для
   `pending` поле `due_at` — момент, с которого worker может забрать запись: время создания или
   время повтора после ошибки (через 1, 5, 15, 60, затем каждые 360 минут). Для `sending` — окончание
   lease (2 минуты после захвата).
5. **Резерв.** Последний запуск по расписанию — по `event=schedule`, ручной запуск в общем списке
   его скрывает:

   ```bash
   gh run list --repo zvenfit/zvenfit-estetika-frontend --workflow telegram-delivery-backup.yml \
     --branch main --event schedule --limit 1 --json createdAt,conclusion
   ```

   Отдельно — время последнего выполненного шага `Retry delivery and check queue health`, включая
   ручные запуски (страница запуска в Actions).
6. **Мьюты и уведомления.** Monium → Mutes: нет ли активного мьюта на alerts Estetika.

### Как понять, что произошло

- **Логи пропали, прямой heartbeat свежий** — worker прочитал очередь. Проверить путь логов и
  селектор п. 2.
- **Пропали оба сигнала** — сверить события триггера (п. 1) и очередь (п. 4). Нет событий триггера —
  остановка таймера, см. [«Ожидающие уведомления»](#ожидающие-уведомления-при-остановке). Если
  события есть, триггер срабатывает. Завершение прохода пока не подтверждено. Искать в логах функции
  `retry_worker_deferred` и записи `level="ERROR"` (селектор п. 2 без `message` и `source`).
- Таймер и резерв вызывают один обработчик, логи и heartbeat от них не различаются. Если источник
  вызова определить нельзя, записать «источник неизвестен». Длительность остановки считается от
  последнего события триггера: успешный запуск резерва её не сбрасывает.

### Ожидающие уведомления при остановке

Предложение, согласует владелец.

- При подтверждённой остановке проверять очередь (п. 4) не реже раза в 10 минут. Через 30 минут от
  последнего события триггера — проверить статус платформы и обратиться в поддержку Yandex Cloud с
  окном пропуска и ID триггера.
- Если у записей наступил срок повтора (`pending` с `due_at` в прошлом) или истёк lease (`sending`
  с `due_at` в прошлом), запустить `Telegram delivery backup` вручную: **Run workflow** на ветке
  `main`. Один запуск берёт не больше `TELEGRAM_RETRY_BATCH_SIZE` записей (сейчас 5).
  Записи со сроком повтора в будущем резерв не заберёт; новые уведомления за это время могут
  появиться, поэтому проверка повторяется по 10-минутному ритму.
- Продолжать, пока очередь продвигается. Если те же записи остаются с тем же `last_error`,
  перезапуски не помогут: разобрать причину по логам функции и передать владельцу.
- После досылки сверить исход именно тех записей, что ждали:

  ```sql
  SELECT notification_id, status, attempts, last_error, delivered_at
  FROM `telegram_outbox`
  WHERE notification_id IN ('<id>'u, '<id>'u);
  ```

  `sent` — доставлено. `failed` — автоматические повторы закончились, но это не значит, что
  сообщение не пришло: Telegram мог принять его, а подтверждение не сохранилось. Перед ручной
  отправкой сверить чат и передать владельцу.
- Если ответ функции потерян (`worker_unavailable`), а Telegram уже принял сообщение, повторная
  отправка может дать второе сообщение
  ([контракт доставки](decisions/003-immediate-and-independent-delivery.md)). Учитывать это перед
  ручным запуском.
- Тот же порядок — если workflow резерва активен, а его шаг доставки давно не выполнялся.

### Пропущенный и упавший запуск резерва

Cron резерва — каждые 5 минут, но GitHub запускает его с задержками в часы (замеры — в
[#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51)). Резерв — дополнительное
покрытие отдельных запусков, а не непрерывный мониторинг.

- **Пропущенный запуск.**
  - Срок обнаружения: автоматически не обнаруживается. Предлагаемый порог — нет запусков по
    расписанию дольше суток (п. 5); при суточной проверке это замечают через 24–48 часов после
    последнего запуска.
  - Фактический получатель: никто.
  - Действие: проверить, что workflow включён:
    `gh api repos/zvenfit/zvenfit-estetika-frontend/actions/workflows/telegram-delivery-backup.yml --jq .state`
    (`active`). В публичном репозитории GitHub отключает расписание после 60 дней без активности.
    Если отключён — включить и запустить вручную; письма о сбоях по расписанию после этого
    приходят тому, кто включил. Если `active`, а запусков нет — проверить очередь (п. 4) и при
    необходимости досылать по [«Ожидающим уведомлениям»](#ожидающие-уведомления-при-остановке).
  - Предел покрытия: пока запуска нет, резерв не досылает очередь.
- **Упавший запуск.**
  - Срок обнаружения: письмо GitHub по завершении запуска.
  - Фактический получатель ([правила GitHub](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs)),
    если у него включены уведомления Actions: о запуске по расписанию — создателю workflow или
    тому, кто позже менял cron; после повторного включения — тому, кто включил; о ручном запуске —
    тому, кто его запустил. Сейчас это владелец monitoring: письма о сбоях 19.11 и 20.11.2026
    пришли ему ([#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51)).
  - Действие: причина — в `::error::` лога запуска. При ошибке OIDC/IAM (`oidc_*`, `iam_*`) запустить
    повторно; при повторе ошибки — проверить федерацию и права сервисного аккаунта. При
    `delivery_needs_attention`, `worker_unavailable` или `worker_http_*` — проверить очередь (п. 4)
    и действовать по [«Ожидающим уведомлениям»](#ожидающие-уведомления-при-остановке).
  - Предел покрытия: письмо описывает только этот запуск. Успешный запуск не подтверждает, что все
    уведомления доставлены: при записях на повторе, которые он не брал (созданных не больше 900 с
    назад), и при прежних `failed` он не падает.

### Окончание ручного контроля

Ручной контроль снимается после переключения alert на `_v2_1m`, когда:

- по селектору самого alert `zfe_retry_worker_heartbeat` (агрегат
  `zvenfit_estetika_retry_worker_log_heartbeat_v2_1m`) идут свежие production-точки;
- alert перешёл в `OK`;
- мьюта на нём нет, уведомление по согласованному каналу приходит;
- штатный таймер отдельно подтверждён событиями триггера (п. 1).

Переключение 08.12.2026: в 18:34 МСК alert перешёл из `Alarm` в `OK` под мьютом; поминутная
сверка окна и состояние до правки — в
[#53](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/53#issuecomment-7523065319).
Остальные три условия на 08.12 выполнены; не выполнено условие про мьют и уведомление: мьют до
11.12.2026 00:00 МСК, уведомление о восстановлении не проверено, ручной контроль продолжается.

Замеры и разбор ноябрьских запусков — в
[#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51).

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

## Время доставки заявок

`scripts/telegram-delivery-report.cjs` считает недельный отчёт о доставке заявок в Telegram по
одному read-only снимку YDB (`leads FULL JOIN telegram_outbox`, только `kind='lead_created'`).
Запрос для консоли YDB записан в начале скрипта.

1. Сверьте имена таблиц. Функция читает `YDB_LEADS_TABLE` и `YDB_TELEGRAM_OUTBOX_TABLE`
   ([настройки](setup.md)). Если у нужной версии функции они заданы, замените в запросе `leads`
   и `telegram_outbox` на эти имена внутри обратных кавычек, не убирая их: функция допускает имя
   с `-`, а YQL разбирает его только в кавычках: без них разбор останавливается на `-`. Иначе
   запрос прочитает другую таблицу.
2. В первой строке запроса укажите понедельник недели по МСК. Неделя отбирается в SQL вместе
   со строками outbox без заявки, поэтому выгрузка не содержит старой истории.
3. Выполните запрос одной командой: все чтения идут из одного снимка. Первая строка результата —
   служебная (`row_type=meta`): время запроса, неделя, число строк недели и время последней записи
   в таблицах. Время запроса повторяется в каждой строке, поэтому строки разных запусков смешать
   нельзя. Скопируйте результат целиком (копия из консоли с колонками, выровненными пробелами,
   TSV или CSV с заголовком) в файл вне репозитория и запустите:

```bash
node scripts/telegram-delivery-report.cjs --threshold-minutes 10 < snapshot.tsv
```

Если строк скопировано меньше, чем указано в служебной строке, отчёт останавливается с
`row_count_mismatch`. Консоль по умолчанию отдаёт не больше 10 000 строк; при упоре в лимит
увеличьте его в настройках консоли. `--week` необязателен и сверяется с неделей из запроса.

Время в аргументах задаётся с зоной: `--cutoff 2026-11-23T00:00:00+03:00` или `...Z`. Время без
зоны и несуществующие даты отклоняются. Порог задаётся в минутах, дробный порог считается точно
(`4.1` — 4 мин 6 с) и одинаково применяется к зрелости, доставке в срок и просрочке.

Консоль не показывает версию чтения снимка. Если часы функции и YDB согласованы, она лежит между
последней записью, видимой в данных (`snapshot.latest_write_seen`), и часами запроса
(`snapshot.query_clock`). Ширина окна выводится в `read_version_window_seconds`: записи, сделанные
внутри окна, могут отсутствовать. По данным снимка записей позже `latest_write_seen` не видно;
отсутствуют ли они на самом деле, снимок не показывает. Ширина выводится с точностью до
микросекунды. Запись с меткой позже часов запроса или доставка с меткой раньше создания заявки дают
`clock_skew_suspected=true`: тогда окно не определено и выводится `null`. Заявка с меткой позже
часов запроса остаётся в отчёте: статус и присутствие в снимке известны, а возраст — нет
(`open.age_unknown`). Доставка, видимая в снимке, считается доставленной, даже если её метка
позже часов запроса. Доставка с меткой раньше создания считается доставленной, но её длительность
неизвестна (`delivery_duration_unknown`): она не входит в квантили и в долю доставленных за порог,
поэтому знаменатель этой доли уменьшается. При `delivery_duration_unknown>0` или
`open.age_unknown>0` проверьте эти заявки по outbox и логам доставки: доля в срок и `overdue`
их не учитывают. Изменения статуса и числа попыток меток
времени не имеют и окно не сужают.

По умолчанию отчёт описывает наблюдаемый снимок (`basis=observed_snapshot`). `cutoff`, `period`,
зрелость и возраст открытых считаются от часов запроса; версия чтения может быть немного раньше.

С `--cutoff` раньше снимка (`basis=historical_cutoff`) когорту на `T` восстановить нельзя: по
позднему снимку не видно, какие заявки были сохранены к `T`. Тогда доли, число заявок, молодых и
открытых — `null`. В `historical_lower_bounds` выводятся нижние оценки: каждая доставленная к `T`
заявка была сохранена до `T` (заявка и outbox пишутся одной транзакцией), а знаменатель взят по
всем видимым заявкам, созданным к `T`. Оценки выводятся, только если снимок заведомо содержит `T`:
последняя видимая запись (`latest_write_seen`) не раньше `T` и `clock_skew_suspected=false`. Иначе
версия чтения может быть раньше `T`, заявки, сохранённые до `T`, могут отсутствовать, и вместо
оценок выводится `historical_lower_bounds=null`,
`historical_lower_bounds_unknown=snapshot_may_precede_cutoff`, а `delivery_seconds.rows=visible_only`
(при охвате — `rows=snapshot`). При редких заявках это обычный результат: охват `T` доказывает
только запись позже `T` (заявка, подписка или доставка). Повторите выгрузку, когда
`latest_write_seen` будет не раньше `T`; для завершённой недели запустите отчёт без `--cutoff`.
Оценки остаются нижними, если после `T` заявки не удалялись и часы экземпляров функции и YDB
согласованы: метка записи ставится до фиксации транзакции, поэтому видимая запись с меткой не
раньше `T` означает, что версия чтения не раньше `T`. `buckets`, `no_outbox` и `outbox_without_lead` в этом режиме
считаются по видимым строкам, а не по когорте; точны только доставленные к `T` и `delivery_seconds`,
если `historical_lower_bounds_unknown=null`.
`retried_leads` всегда считается на момент снимка: история попыток не хранится.

`row_type` в запросе задан текстом (`'meta'u`, `'lead'u`), поэтому копия не зависит от настройки
консоли «Display binary data in plain text». Если значения всё же пришли в base64, отчёт
останавливается с `row_type_shown_as_binary`.

Медиана для чётного числа доставок — среднее двух центральных значений, p95 — метод ближайшего
ранга. Отчёт выводит только агрегаты: доставлено к `T`, доставлено за порог среди заявок старше
порога, молодые, открытые с возрастом и просрочкой, `failed`, заявки без строки outbox и строки
outbox без заявки. Внутри расчёта заявки различаются по полному ID, в вывод ID не попадают. Число
сообщений у получателя по outbox не определяется (`recipient_messages=unknown`). Граничные случаи
проверяет `npm run test:monitoring`.
