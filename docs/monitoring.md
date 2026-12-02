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
для отбора Estetika не подходит: обе площадки пишут в один проект, а функция трафика клуба пишет
полный URL просмотра, и переход на сайт клуба с `utm_source=zvenfit-estetika` попадает в выборку
(локальная проверка владельца, ревью #64 01.12.2026). Для выгрузки логов production — селектор с
`resource_id` выше. 30.11.2026 на живых записях проверен
запрос с `message="retry_worker_completed"` и `meta.json_payload=*"zvenfit-estetika"`: в записях
метка `resource_id="d4eo2hs99oj4tv1cn0d8"`. 01.12.2026 за сутки до 15:17 МСК первые записи селектора
с этой меткой, `source="user"` и `message="retry_worker_completed"` совпали с подстрокой до
миллисекунд, гистограммы одинаковые; выдачи целиком не сравнивались.

Log metrics ниже пока читают `service="default"` и `meta.*`, поэтому их агрегаты пусты. Это
затрагивает десять alerts, построенных на `logging_aggregates`: ошибки хранилища и outbox,
окончательные сбои Telegram, повторы и медленные операции YDB, блокировки rate limit, аномальный
объём обращений, повторные сбои чтения очереди, heartbeat retry-worker, внутренние ошибки rate
limiter и сбои экспорта метрик. Пять других правил от этих агрегатов не зависят: ошибки выполнения
и ограничения запуска функции и ошибки retry-trigger читают платформенные метрики, заполнение
хранилища — метрику YDB, рост очереди доставки — прямую метрику worker. Последняя обновляется
только успешным проходом worker, а при отсутствии данных alert остаётся `OK`, поэтому остановку
worker он тоже не покажет. См. [проверку свежести](#проверка-свежести-retry-worker).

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
`retry_worker_completed`. По замыслу остановку ловит alert `zfe_retry_worker_heartbeat`
(«ZvenFit Estetika · Retry-worker: нет активности», `No data = Alarm`). Его агрегат
`zvenfit_estetika_retry_worker_log_heartbeat_1m` читает `service="default"` и `meta.*`, поэтому
alert в `Alarm` с `No metrics found by selectors` (наблюдалось 08.11 —
[#36](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/36) — и 30.11.2026) и настоящую
остановку от этого состояния не отличает. Мьют этого alert закончился 19.11.2026 00:00 МСК
([#36](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/36)).
До восстановления alert (см. «Окончание») свежесть предлагается проверять вручную.

Предложение, подтверждает владелец в [#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51):

- **Ответственный:** владелец monitoring, получатель alert-уведомлений и писем GitHub о сбоях
  резерва.
- **Частота:** раз в сутки до восстановления alert. Срабатывание heartbeat-alert сейчас
  поводом не служит: он повторяется независимо от состояния worker.
- **Ограничение:** суточная проверка находит только длительную остановку; короткие пропуски
  таймера видны лишь задним числом по логам. Предлагается принять это ограниченное покрытие до
  восстановления alert.
- **Окончание:** ручная проверка снимается, только когда сам alert `zfe_retry_worker_heartbeat` по
  своему `metricSelector` (`service="logging_aggregates"`,
  `name="zvenfit_estetika_retry_worker_log_heartbeat_1m"`,
  `meta.application="zvenfit-estetika-frontend"`, `meta.environment="production"`,
  `meta.service="zvenfit-estetika-telegram-lead"`; при исправлении метки могут измениться) видит
  свежие production-точки, переходит в `OK` и держится в `OK` не меньше часа подряд, причём в этот
  час не было запусков резерва (п. 6): alert берёт `max` за 5 минут, и один проход резерва даёт
  около 5 минут `OK` при остановленном таймере. Первая точка на графике агрегата этого не доказывает: после исправления
  источника и группировки у новой серии может не быть меток `meta.*`, которые ждёт alert, и он
  останется в `No data`.

### Что смотреть

1. **Мьюты.** Monium → Mutes: нет ли активного мьюта на alerts Estetika.
2. **Логи worker.** Raw logs за последний час:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="__serverless-functions__", resource_id="d4eo2hs99oj4tv1cn0d8", source="user", message="retry_worker_completed"}
   ```

   `resource_id` — облачный ID production-функции. Подстрока `meta.json_payload=*"zvenfit-estetika"`
   окружение не отделяет: запись другого экземпляра с тем же именем приложения прошла бы
   проверку при остановленном production. Если функцию пересоздадут, ID сменится; актуальный ID —
   в консоли: Cloud Functions → `zvenfit-estetika-telegram-lead` → Обзор. Проверено 01.12.2026 за
   сутки до 15:17 МСК: первые записи этого запроса и запроса с подстрокой совпали до миллисекунд,
   на гистограммах обоих 13–16 записей на столбец; выдачи целиком не сравнивались.

   30.11.2026 по 11 записям 17:50–18:00 МСК интервал между ними 32–86 с, в среднем около минуты,
   поэтому в отдельной минуте записи может не быть. Предлагаемый порог: последняя запись не старше
   5 минут, окно для вывода об остановке — не меньше 10 минут. Порог относится к последней записи,
   источник которой по п. 6 — таймер. Запись от запуска резерва, в том числе своего ручного, или с
   неизвестным источником работу таймера не подтверждает.
3. **Прямой heartbeat.** Metrics explorer:

   ```text
   {project="folder__b1ge1e4iopttj79hfdfm", cluster="default", service="zvenfit-estetika-frontend", name="zvenfit_estetika_retry_worker_heartbeat", application="zvenfit-estetika-frontend", environment="production", component="zvenfit-estetika-telegram-lead", resource_id="zvenfit-estetika-telegram-lead"}
   ```

   Норма — значение `1` около раза в минуту. Не отличает вызов таймера от вызова резерва.
4. **Таймер.** Консоль: Cloud Functions → Триггеры → `zvenfit-estetika-telegram-retry` →
   Мониторинг. Норма: статус Active, график Read events около `1/60 ≈ 0.017/с` без провалов до
   нуля, на графиках ошибок вызова и DLQ — «Нет данных».
5. **Очередь.** Поля `outbox_pending` и `oldest_pending_age_seconds` в payload записей из п. 2 и
   direct gauge `zvenfit_estetika_telegram_oldest_pending_age_seconds` с метками из п. 3
   обновляются только успешным проходом worker. Норма — `0`. Растущий возраст при живом worker сам
   по себе сбоем не является: за проход уходит не больше `TELEGRAM_RETRY_BATCH_SIZE` уведомлений
   (по умолчанию и сейчас 5, максимум 25), и при 15 уведомлениях с одним временем создания возраст
   растёт 60 → 120 с, а очередь сокращается 10 → 5 → 0 (локальный стенд, 01.12.2026). Сбой
   доставки — если за те же проходы `outbox_pending` не уменьшается, `sent` равен 0 при
   `skipped` = 0 или попытки заканчиваются `pending` или `failed`. Если worker остановился, эти
   значения остаются от последнего прохода, и ноль может быть устаревшим: очередь была пуста тогда,
   а новое уведомление, которое не удалось отправить сразу, ждёт. Поэтому, если в п. 2 нет свежих
   записей или в п. 4 нет событий за последние 10 минут, outbox проверяется напрямую в YDB.
   Консоль: Managed Service for YDB → `zvenfit-estetika-leads` → редактор запросов (нужен доступ на
   чтение к базе). Имя таблицы — значение `YDB_TELEGRAM_OUTBOX_TABLE` production-функции, по
   умолчанию `telegram_outbox`; другое имя подставить внутри обратных кавычек, не убирая их: имя
   может содержать `-`. Запрос только читает:

   ```sql
   SELECT
     CurrentUtcTimestamp() AS checked_at,
     COUNT_IF(status = 'pending'u) AS pending,
     COUNT_IF(status = 'sending'u) AS sending,
     MIN(created_at) AS oldest_created_at,
     DateTime::ToSeconds(CurrentUtcTimestamp() - MIN(created_at)) AS oldest_age_seconds,
     MIN(IF(status = 'pending'u, due_at)) AS next_pending_due_at,
     MIN(IF(status = 'sending'u, due_at)) AS earliest_lease_until
   FROM `telegram_outbox` VIEW idx_telegram_outbox_status_created
   WHERE status = 'pending'u OR status = 'sending'u;
   ```

   Запрос всегда возвращает одну строку; при пустой очереди — нули и `null`.
   - `pending + sending = 0` — ждущих уведомлений нет.
   - Время с суффиксом `Z` — UTC (МСК = UTC+3); «в прошлом» значит раньше `checked_at`.
   - `oldest_age_seconds` — возраст старейшего ждущего уведомления по часам YDB, в целых секундах
     с отбрасыванием дробной части. Отрицательное значение — часы функции впереди часов YDB не
     меньше чем на 1 с; меньшее расхождение отрицательного значения не даёт.
   - `next_pending_due_at` — ближайший момент, с которого worker может забрать `pending`: у
     уведомления без попыток отправки — время создания; после неудачной попытки, в том числе
     немедленной при приёме, — время повтора: через 1, 5, 15, 60, затем каждые 360 минут после
     ошибки. После `MAX_TELEGRAM_ATTEMPTS` попыток (по умолчанию и сейчас 12, около 43 ч)
     уведомление становится `failed` и в запрос не попадает. Момент в прошлом при остановленном
     таймере значит, что уведомление никто не забирает. `pending > 0` при
     `next_pending_due_at = null` значит, что у уведомления нет срока и worker его не заберёт:
     записать в [#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51) и передать владельцу.
   - `earliest_lease_until` — ближайшее окончание lease `sending` (lease 2 минуты). Lease в
     прошлом значит, что прерванная отправка ждёт повторного захвата.

   Запрос не показывает `failed`: после последней попытки уведомление выпадает из очереди и из
   `queue_pending`, а alert окончательных сбоев читает пустой агрегат. Окончательные сбои за 7 дней
   по дате создания:

   ```sql
   SELECT COUNT(*) AS failed_7d, MAX(created_at) AS last_failed_created_at
   FROM `telegram_outbox` VIEW idx_telegram_outbox_status_created
   WHERE status = 'failed'u AND created_at > CurrentUtcTimestamp() - Interval('P7D');
   ```

   `failed_7d > 0` — уведомление в Telegram не пришло и само повторяться не будет: записать
   `last_failed_created_at` в [#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51) и передать владельцу
   (предложение). В сырых логах такие уведомления видны как `telegram_delivery_failed_permanently`.

   Если запрос не выполняется, состояние очереди неизвестно, и уведомления могут ждать.
   Предложение, согласует владелец: записать время и один раз запустить резерв вручную. Он читает
   очередь через функцию и заодно досылает уведомления со сроком или lease в прошлом, поэтому
   возможен дубль (см. [«Пропущенный и упавший запуск резерва»](#пропущенный-и-упавший-запуск-резерва)).
   В строке `backup_delivery_completed` лога запуска:
   - `queue_pending` — уведомления `pending` и `sending` после прохода (в записи worker это поле —
     `outbox_pending`), `oldest_pending_age_seconds` — возраст старейшего;
   - `processed` меньше размера пакета при `queue_pending` больше 0 — остальные ждут срока повтора
     или lease, повторный запуск до срока их не заберёт; `processed` равен размеру пакета —
     запустить ещё раз;
   - `pending` — уведомления этого прохода после неудачной попытки, а не размер очереди;
     `skipped` — уведомления, которые забрал параллельный вызов.

   Если запуск упал с `worker_deferred`, worker тоже не прочитал YDB; при `worker_http_5xx` функция
   упала или превысила таймаут, причина — в логах функции. В обоих случаях проверить статус базы в
   консоли и на [status.yandex.cloud](https://status.yandex.cloud), повторять запрос каждые
   10 минут, пока он не выполнится, затем шаг 1 «Пропуска штатного вызова», и записать результат в
   [#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51).
6. **Резерв.** GitHub Actions → workflow `Telegram delivery backup`: время и результат запусков за
   окно проверки, по расписанию и ручных. Резерв вызывает тот же обработчик тем же
   `TimerMessage`. Время старта запуска не подходит для определения источника: функцию вызывает
   шаг `Retry delivery and check queue health`, который начинается позже. По 109 запускам по
   расписанию 01.11–01.12.2026 шаг начинался через 6–20 с после старта (один раз, 04.11, job ждал
   запуска 21,6 мин) и длился 1–7 с, в 23 запусках он закончился уже в следующей минуте или
   позже. Например, 24.11.2026 запуск стартовал в 09:21:58 МСК, а шаг шёл 09:22:15–09:22:19.
   Интервал шага:

   ```bash
   gh run view <run_id> --repo zvenfit/zvenfit-estetika-frontend --json jobs \
     --jq '.jobs[].steps[] | select(.name=="Retry delivery and check queue health") | [.startedAt, .completedAt]'
   ```

   Время в UTC, секунды усечены. Можно взять и лог запуска с отметками времени: начало — строка
   `Run node scripts/retry-delivery-backup.cjs`, ответ функции получен до строки
   `backup_delivery_completed`. `gh` и лог запуска дают UTC (суффикс `Z`), веб-интерфейс GitHub —
   пояс браузера, Monium — пояс из своих настроек, консоль
   Yandex Cloud — пояс браузера; всё привести к одному поясу. События триггера смотреть на графике
   п. 4 с окном не больше часа. Источник записи определяется так:
   - если шаг не получил ответ функции (`worker_unavailable`, таймаут job, отмена запуска, сбой
     runner; в логе шага нет строки `backup_delivery_completed`), функция могла записать результат
     после конца шага: источник записей ещё 2 минуты после интервала шага неизвестен. 2 минуты —
     таймаут функции: по умолчанию 120 с (`YC_LEAD_TIMEOUT`), фактическое значение — в версии
     функции в консоли;
   - интервал шага расширяется на 2 с с каждой стороны: секунды усечены, а часы GitHub и Yandex
     Cloud разные. Запас 2 с — допущение, расхождение часов не измерялось;
   - запись внутри расширенного интервала — от резерва, если в минуту записи и в предыдущую в п. 4
     нет событий триггера (вызов таймера мог начаться минутой раньше); если события есть, источник
     неизвестен;
   - запись вне расширенных интервалов всех запусков резерва и вне окон из первого пункта — от
     таймера, если функцию не вызывали вручную (консоль, `yc serverless function invoke`, прямой
     HTTP-вызов с телом `TimerMessage`: функция публичная): такие вызовы правило не различает.

### Пропуск штатного вызова

- **Признак:** в п. 4 нет событий, а записи из п. 2 и точки из п. 3 пропали одновременно.
  Одновременное молчание логов и прямой метрики показывает, что не было успешных проходов и логи не
  терялись. Что не было и вызовов, следует из отсутствия событий триггера (п. 4), запусков резерва
  в окне (п. 6) и записей `retry_worker_deferred` и `ERROR` функции.
- **Независимые свидетельства:** записи п. 2 и точки п. 3 имеют общий источник — успешное чтение
  очереди, и их даёт любой вызов, в том числе резерва. Поэтому:
  - длительность остановки таймера считается от последнего события самого триггера в п. 4; свежий
    запуск резерва её не сбрасывает и порог в 30 минут (шаг 3) не отменяет;
  - системные записи для подсчёта вызовов не подтверждены: 01.12.2026 на функции клуба за час
    16:40–17:40 МСК селектор `source="system"`, `message=*"REPORT"` нашёл 3 записи (две с
    `Function Init Duration`) при проходах worker примерно раз в минуту; на функции Estetika не
    проверялся. Приходят ли остальные `REPORT` в другом виде или не приходят вовсе, не
    установлено; `START` и `END` не проверялись. Независимого от чтения очереди счётчика вызовов в
    runbook пока нет;
  - если в п. 4 события есть, а записей п. 2 нет, таймер работает, но проход worker не
    завершается: искать `retry_worker_deferred` (поле `stage` в `meta.json_payload`: `delivery`
    или `queue_health`) и записи `level="ERROR"` с `source="user"` и `source="system"` (селектор
    п. 2 без `message` и `source`), смотреть графики ошибок вызова в п. 4, очередь проверить
    запросом п. 5.
- **Срок обнаружения:** до следующей ручной проверки, при суточной частоте — до суток. Резерв
  остановку таймера не замечает: он сам досылает очередь и падает, только если в его проходе
  попытки закончились `pending` или `failed` или возраст старейшего уведомления больше 900 с. При пустой
  очереди его запуск проходит успешно.
- **Фактический получатель:** никто автоматически; heartbeat-alert сейчас этого не различает.
- **Действие (предложение, согласует владелец):**
  1. Выполнить оба запроса из п. 5 (очередь и `failed_7d`): значения из логов и direct gauge при
     остановке устаревают.
     - `pending + sending = 0` — записать окно пропуска и повторять запрос п. 5 каждые 10 минут
       до восстановления таймера: в п. 4 снова идут события, в п. 2 есть запись, источник которой
       по п. 6 — таймер.
     - `oldest_age_seconds` больше 600, а `next_pending_due_at` или `earliest_lease_until` раньше
       `checked_at` — шаг 2.
     - Иначе (старейшему не больше 600 с или все сроки и lease в будущем) — повторить запрос в
       более поздний из двух моментов: когда возраст старейшего превысит 600 с (через
       `600 − oldest_age_seconds` секунд) и когда наступит ближайший из `next_pending_due_at` и
       `earliest_lease_until`; затем снова шаг 1.

     К суточному режиму вернуться, когда очередь пуста и таймер восстановился.
  2. Запустить `Telegram delivery backup` вручную: **Run workflow** на ветке
     `main` (job выполняется только с `main`, нужны права на запуск workflow). Письмо о сбое этого
     запуска GitHub отправит тому, кто его запустил, если у него включены уведомления Actions.
     Один запуск берёт не больше `TELEGRAM_RETRY_BATCH_SIZE` уведомлений (сейчас 5) и только со
     сроком или lease в прошлом. Уведомление с `earliest_lease_until` в прошлом могло уже прийти в чат:
     повторная отправка даст второе сообщение (см. «Упавший запуск»). Затем повторить запрос из
     п. 5. Если остались уведомления со сроком или lease в прошлом, запустить ещё раз. Уведомления со сроком в будущем (повтор после ошибки Telegram,
     до 6 ч) резерв до этого срока не заберёт, а запуск упадёт с `delivery_needs_attention`, если
     старейшему больше 900 с. Пустая очередь после ручных запусков не значит, что уведомления
     доставлены: последняя попытка могла перевести уведомление в `failed`, и следующий запуск
     резерва вернёт успех с `sent=0` и `queue_pending=0`. Перед закрытием выполнить запрос
     `failed_7d` из п. 5 и сравнить с результатом до досылки; при росте — действие для
     `failed_7d > 0`.
  3. Если с последнего события триггера прошло больше 30 минут, проверить статус платформы и
     обратиться в поддержку Yandex Cloud с окном пропуска и ID триггера, даже если резерв за это
     время прошёл успешно.
- **Предел покрытия:** пропуски короче интервала ручной проверки обнаруживаются только задним
  числом.

### Пропущенный и упавший запуск резерва

Cron резерва — каждые 5 минут, но GitHub запускает его с задержками. По истории 14.10–30.11.2026
(212 запусков по расписанию, 211 промежутков) промежуток составлял 1,8–11,6 ч, в среднем 5,3 ч. Резерв —
дополнительное покрытие отдельных запусков, а не непрерывный мониторинг.

- **Пропущенный запуск.**
  - Срок обнаружения: автоматически не обнаруживается; отсутствие запуска в течение нескольких
    часов нормально. Предлагаемый порог для ручной проверки — нет запусков по расписанию дольше
    суток. Считать по последнему запуску с `event=schedule`: ручной запуск появится в списке
    Actions как свежий успешный run и скроет пропуск cron.

    ```bash
    gh run list --repo zvenfit/zvenfit-estetika-frontend --workflow telegram-delivery-backup.yml \
      --branch main --event schedule --limit 1 --json createdAt,conclusion
    ```

    Доставку проверяет отдельно последний выполненный шаг резерва, включая ручные запуски (п. 6).
    При суточной проверке непрерывное отсутствие запусков по расписанию замечают через 24–48 часов
    после последнего: запуск в 17:01 при проверке в 17:00 на следующий день ещё укладывается в
    порог, и пропуск виден только через сутки после этого.
  - Фактический получатель: никто.
  - Действие: проверить, что workflow не отключён (`active` — включён); в публичном репозитории
    GitHub отключает расписание после 60 дней без активности:

    ```bash
    gh api repos/zvenfit/zvenfit-estetika-frontend/actions/workflows/telegram-delivery-backup.yml --jq .state
    ```

    Если отключён, включить и запустить вручную. После повторного включения
    письма о сбоях по расписанию будут приходить тому, кто включил: попросить его подтвердить, что
    уведомления Actions включены, или попросить владельца monitoring включить расписание самому.
    После следующего запуска по расписанию проверить его actor (команда ниже, в «Упавший
    запуск»).
  - Предел покрытия: пока запуска нет, резерв не досылает очередь и ничего не проверяет.
- **Упавший запуск (failed run).**
  - Срок обнаружения: письмо GitHub приходит по завершении упавшего запуска; время доставки
    письма не измерялось.
  - Фактический получатель ([правила GitHub](https://docs.github.com/en/actions/concepts/workflows-and-actions/notifications-for-workflow-runs));
    письмо приходит, только если у получателя включены уведомления Actions:
    - о запуске по расписанию — создателю workflow, а если cron в
      `.github/workflows/telegram-delivery-backup.yml` потом менял другой человек, то ему;
    - если расписание отключали и снова включили — тому, кто включил;
    - о ручном запуске — тому, кто его запустил.

    По `git log` получателя не определить: изменения cron вливались через интерфейс GitHub, и в
    истории виден автор PR, а повторное включение в истории не отражается. Получателя писем о
    запусках по расписанию, по-видимому, показывает actor последнего такого запуска:

    ```bash
    gh api 'repos/zvenfit/zvenfit-estetika-frontend/actions/workflows/telegram-delivery-backup.yml/runs?event=schedule&per_page=1' \
      --jq '.workflow_runs[0].actor.login'
    ```

    01.12.2026 это владелец monitoring. Оба письма о сбоях 19.11 и 20.11.2026 пришли ему
    (подтверждено 27.11 в [#51](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/51)); из них же выведено совпадение actor и
    получателя, документацией GitHub оно не подтверждено.
  - Успешный запуск не подтверждает, что все уведомления доставлены: он падает только по исходам
    своего прохода и при возрасте старейшего больше 900 с. Уведомление на повторе после ошибки
    (`processed=0`, `queue_pending=1`, возраст меньше 900 с) и прежние `failed` дают успешный запуск
    (локальный стенд, 01.12.2026); их видно запросами п. 5, а окончательные сбои — ещё и по
    `telegram_delivery_failed_permanently` в логах.
  - Причина — в `::error::` лога запуска: в этом проходе попытки закончились `pending` или `failed`,
    `oldest_pending_age_seconds` больше 900 с (`delivery_needs_attention`), либо ошибка OIDC/IAM,
    вызова функции или формата ответа (`oidc_*`, `iam_*`, `worker_unavailable`, `worker_http_*`,
    `worker_deferred`, `worker_invalid_*`, `worker_response_too_large`, `missing_configuration`,
    `invalid_resource_id`, `invalid_oidc_endpoint`, `backup_failed`). Сбой по `timeout-minutes`
    или runner кода `::error::` не даёт.
  - Действие: открыть лог запуска. При ошибке OIDC/IAM запустить workflow повторно и, если ошибка
    повторится, проверить федерацию и права сервисного аккаунта. При `worker_unavailable` исход
    вызова неизвестен. Резерв ждёт ответа функции до 130 с, а lease уведомления действует 120 с.
    Если Telegram уже принял сообщение, а функция прервалась до записи подтверждения, к моменту
    ручного повтора lease, скорее всего, истёк и уведомление можно забрать снова: очередь
    останется согласованной, но при повторной отправке в чат придёт второе сообщение. Тот же риск
    у штатного повтора таймером
    ([контракт доставки](decisions/003-immediate-and-independent-delivery.md)). Исход так же
    неизвестен при `worker_http_5xx`, если функция упала или превысила таймаут после отправки в
    Telegram. Предложение, согласует владелец: выполнить запрос из п. 5. Если
    `earliest_lease_until` позже `checked_at`, уведомление пока не заберёт ни таймер, ни резерв:
    дождаться окончания lease и повторить запрос. Если раньше, следующий проход заберёт его и может
    отправить второе сообщение: при работающем таймере (п. 4) и свежих записях п. 2 ручной запуск
    не нужен, при остановленном резерв запускается с этим риском. Если `sending = 0`
    (`earliest_lease_until` — `null`), прерванной отправки нет: ждущие уведомления — по п. 5 и
    «Пропуск штатного вызова». При `delivery_needs_attention` проверить очередь запросом из п. 5 и
    логи доставки.
  - Предел покрытия: письмо описывает только этот запуск, а не состояние очереди между запусками.

### Выполненные проверки

- **01.12.2026, запрос outbox (п. 5).** Проверен на локальной YDB 24.4 на таблице, созданной
  `bootstrapSchema` функции; записи создавал код хранилища (`recordLead`), дальше их меняли worker и
  `scripts/retry-delivery-backup.cjs` (подменены Telegram, часы и HTTP-транспорт
  OIDC/IAM/функции): пустая очередь, пакет 5 из 7 и 15 уведомлений (очередь 10 → 5 → 0, возраст
  60 → 120 → 0), повтор после ошибки, уведомление на повторе при успешном запуске резерва, lease и
  повторная отправка после него, `failed` после 12 попыток, параллельные проходы. На production-базе и в
  консоли Yandex Cloud запрос не выполнялся; таймер, Monium, письма GitHub и прерывание функции по
  таймауту так не проверить.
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
