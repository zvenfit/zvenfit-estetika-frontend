# Complete Question Banks Specification (Bank A – Bank P)

---

### Bank A — Public Contracts & DTOs
*Выбирается, если волна затрагивает схемы запросов/ответов, сериализацию, внешние интеграции или публичные интерфейсы.*

- **A1. What if a client sends unknown or unexpected fields in the payload?**
  - **Answer**: Входные схемы строго валидируются (Pydantic `extra="forbid"` / Zod `strict()`). Лишние поля отклоняются со статусом 422.
  - **Evidence**: `test_payload_with_unexpected_fields_returns_422`.
- **A2. What if a required field is missing or null?**
  - **Answer**: Схемы объявляют обязательные поля без дефолтов; валидатор генерирует детерминированное сообщение об ошибке.
  - **Evidence**: `test_missing_required_fields_validation_error`.
- **A3. What if the contract crosses a process, provider, or public API boundary?**
  - **Answer**: Используется антикоррупционный слой (Anti-Corruption Layer / Mapper). DTO провайдера мапится только в строго разрешенный список внутренних доменных полей. Сырые DTO третьих сторон не просачиваются в домен.
  - **Evidence**: `test_provider_anti_corruption_mapper`, `test_signed_lifecycle_contract`.
- **A4. What if the payload size exceeds expected limits?**
  - **Answer**: Установлен максимальный размер тела запроса (body size limit) на уровне шлюза/мидлвари.
  - **Evidence**: `test_oversized_payload_rejected_with_413`.
- **A5. What if enum values are added or deprecated in the upstream service?**
  - **Answer**: Неизвестные значения енамов обрабатываются через fallback/UNKNOWN без падения всего сервиса.
  - **Evidence**: `test_unknown_enum_graceful_fallback`.
- **A6. What if a field contains personal, commercial, secret, or policy-sensitive data?**
  - **Answer**: Поле помечается как секретное/PII, исключается из логирования (log redaction), хешируется или шифруется перед персистентностью.
  - **Evidence**: `test_sensitive_data_redacted_in_logs_and_receipts`.

---

### Bank B — Architecture & Layering Boundaries
*Выбирается при добавлении новых компонентов, разграничении ответственности или рефакторинге.*

- **B1. What if the transport layer (Router/Controller) contains business logic?**
  - **Answer**: Роутер только парсит ввод, проверяет базовую авторизацию и вызывает доменный сервис.
  - **Evidence**: Архитектурный линтер (`check_layering` / `check_architecture.py`).
- **B2. What if a low-level domain imports a high-level application/transport layer?**
  - **Answer**: Зависимости направлены только внутрь (Dependency Inversion). Доменные сущности ничего не знают о веб-фреймворке.
  - **Evidence**: Тест направленности импортов / AST-анализ графа зависимостей.
- **B3. What if circular dependencies are introduced between modules?**
  - **Answer**: Выделяются общие контракты/интерфейсы в shared/common слой.
  - **Evidence**: `scripts/check_no_circular_imports`.

---

### Bank C — Runtime Execution, Timeouts & Transient Failures
*Выбирается, если волна содержит сетевые вызовы, взаимодействие с внешними сервисами, воркерами или очередями.*

- **C1. What if the external provider times out or responds with 5xx?**
  - **Answer**: HTTP-клиент настроен с явными таймаутами (connect/read) и ретраями с экспоненциальным бэкоффом (jitter). При длительном сбое срабатывает Circuit Breaker.
  - **Evidence**: `test_provider_timeout_triggers_exponential_backoff`, `test_circuit_breaker_trips`.
- **C2. What if a transient network partition occurs during execution?**
  - **Answer**: Операция атомарно откатывается; задача возвращается в очередь с отложенным повтором (backoff).
  - **Evidence**: `test_transient_failure_reschedules_task`.
- **C3. What if a transient failure occurs after an external write but before local commit?**
  - **Answer**: Идемпотентный шлюз проверяет статус операции по внешнему идентификатору (claim-check/outbox) перед повторной записью.
  - **Evidence**: `test_external_write_recovery_from_prior_receipt`.
- **C4. What if background process / worker is killed abruptly (SIGKILL/restart)?**
  - **Answer**: Состояние шагов персистится в checkpoints; после рестарта воркер подхватывает работу с последнего чекпоинта без дублирования отправки.
  - **Evidence**: `test_worker_crash_recovery_resumes_from_checkpoint`.

---

### Bank D — Data Integrity, Persistence & Schemas
*Выбирается при изменении моделей БД, миграций, транзакций или запросов.*

- **D1. What if a database migration needs to be rolled back?**
  - **Answer**: Каждая миграция Alembic/Prisma обязана содержать обратимый и протестированный `downgrade()`.
  - **Evidence**: `test_migration_upgrade_and_downgrade_cycle`.
- **D2. What if a query introduces an N+1 problem under load?**
  - **Answer**: Связанные сущности загружаются жадно (`selectinload`/`joinedload`) или батчами.
  - **Evidence**: `test_query_count_remains_constant_regardless_of_entity_count`.
- **D3. What if concurrent transactions modify the same entity?**
  - **Answer**: Используется оптимистическая блокировка (`version_id`) или `SELECT FOR UPDATE` для критических счетчиков.
  - **Evidence**: `test_concurrent_updates_optimistic_lock_conflict_handled`.
- **D4. What if foreign keys are orphaned upon parent deletion?**
  - **Answer**: Явные `ON DELETE RESTRICT` или `ON DELETE CASCADE` на уровне схемы с обязательным индексом на колонке внешнего ключа.
  - **Evidence**: Проверка схемы БД / `test_foreign_key_constraint_enforced`.

---

### Bank E — Security, Permissions & Sensitive Data
*Выбирается, если затронута авторизация, роли, ключи API, токены или пользовательские данные.*

- **E1. What if an authenticated user requests an object belonging to another tenant (IDOR)?**
  - **Answer**: Все запросы фильтруются по `tenant_id` / `owner_id` на уровне сервиса или репозитория.
  - **Evidence**: `test_cross_tenant_access_returns_403_or_404`.
- **E2. What if tokens or passwords are logged in debug/error outputs?**
  - **Answer**: Кастомный лог-форматтер маскирует поля `Authorization`, `token`, `password`, `secret`.
  - **Evidence**: `test_logger_redacts_auth_headers_and_secrets`.
- **E3. What if input contains malicious injections (SQL, XSS, Command)?**
  - **Answer**: Запрещен динамический SQL через конкатенацию; используются только параметризованные запросы ORM.
  - **Evidence**: AST-проверка отсутствия сырого `text(f"...")` + негативные тесты инъекций.

---

### Bank F — Concurrency & Distributed State
*Выбирается, если операция может выполняться параллельно в нескольких инстансах.*

- **F1. What if two workers pick up the same event simultaneously?**
  - **Answer**: Используется распределенная блокировка Redis (с TTL) или транзакционный селектор (`SELECT ... FOR UPDATE SKIP LOCKED`).
  - **Evidence**: `test_concurrent_worker_execution_only_one_acquires_lock`.
- **F2. What if a Redis lock expires before processing finishes?**
  - **Answer**: Реализован фоновый продлевающий watchdog либо TTL взят с 3-кратным запасом к максимальному таймауту.
  - **Evidence**: `test_lock_ttl_safeguard`.

---

### Bank G — Idempotency & Deduplication
*Выбирается для вебхуков, транзакций платежей, рассылок и создания сущностей.*

- **G1. What if the same webhook or request is delivered 2+ times?**
  - **Answer**: Каждое входящее событие проверяется по таблице/ключу идемпотентности (`idempotency_key` или `external_event_id`). Повторный вызов возвращает закэшированный результат без сайд-эффектов.
  - **Evidence**: `test_duplicate_webhook_delivery_processed_once`.
- **G2. What if a user double-clicks the "Submit" button?**
  - **Answer**: Клиент генерирует `Idempotency-Key` заголовок, сервер атомарно блокирует повторное исполнение.
  - **Evidence**: `test_double_submit_with_same_idempotency_key`.

---

### Bank I — Observability & Audit Logs
*Выбирается для финансовых, административных и критических бизнес-действий.*

- **I1. What if an incident occurs and we need to reconstruct the timeline?**
  - **Answer**: Каждое действие пишет структурированный лог с `trace_id`, `actor_id`, `entity_id` и дельтой изменений.
  - **Evidence**: `test_audit_event_recorded_on_state_transition`.
- **I2. What if critical metrics (error rates, latencies) are missing?**
  - **Answer**: Добавлены Prometheus/StatsD метрики на вызов внешних сервисов и обработку очередей.
  - **Evidence**: `test_metrics_incremented_on_operation`.

---

### Bank K — Backward Compatibility & Deprecation
*Выбирается при изменении существующих таблиц, протоколов или публичных API.*

- **K1. What if clients are still using the old API version?**
  - **Answer**: Изменения проводятся по протоколу Expand-and-Contract (двойная запись / депрекация). Старый эндпоинт помечается как deprecated, но продолжает работать.
  - **Evidence**: `test_legacy_endpoint_maintains_compatibility`.
- **K2. What if a database column cannot be dropped immediately?**
  - **Answer**: Колонка объявляется nullable, код перестает ее читать, и только в следующем релизе она удаляется отдельной миграцией.
  - **Evidence**: `test_code_does_not_depend_on_deprecated_column`.

---

### Bank P — Performance Budgets & Limits
*Выбирается для списочных запросов, тяжелых вычислений, батчинга или экспорта.*

- **P1. What if the list endpoint is queried without pagination?**
  - **Answer**: Пагинация обязательна с жестким `max_limit` (например, 100).
  - **Evidence**: `test_unpaginated_request_enforces_default_and_max_limit`.
- **P2. What if processing consumes excessive RAM on large files?**
  - **Answer**: Данные читаются потоком (streaming / generators / chunked processing).
  - **Evidence**: `test_memory_usage_under_100mb_for_100k_records`.
