# ZvenFit Estetika — список задач

Исходный production rollout проверен **2026-08-17**: отдельная инфраструктура Estetika создана и развёрнута через
разделённые deploy/verifier OIDC subjects. Production observability rollout прошёл в
[run #32030115816](https://github.com/zvenfit/zvenfit-estetika-frontend/actions/runs/32030115816).
Build/deploy jobs и deploy/verifier/storage/runtime identities разделены, Object Storage получает
bucket-scoped ephemeral credentials, прежние статические cloud keys отозваны. Git desired state
обновлён и применён: live Monium содержит 9 log metrics, 2 notification channels, 14 alerts,
12 operational charts, alert overview, памятку **Как читать дашборд** и строку быстрых ссылок.
Read-only drift совпал с Git; synthetic smoke
подтвердил пороги и 13 успешных отправок в Telegram/email. Production-заявки и подписка сохранены
в YDB и доставлены в Telegram после внедрения DNS-first failover. До приёма реальных заявок
остаются юридические решения.

Обновление **2026-09-19**: исправления диагностики retry и slow-log threshold из `20af273`
развёрнуты в [run #35444306516](https://github.com/zvenfit/zvenfit-estetika-frontend/actions/runs/35444306516);
quality checks, YDB verification и read-only production smoke прошли. Паритет с текущим
upstream `8e568f0` подтверждён локально и в
[run #35444430978](https://github.com/zvenfit/zvenfit-estetika-frontend/actions/runs/35444430978).
Все пять локальных проверок из `project-checks.json` прошли без ошибок и пропусков.
На срезе 19 сентября live-retention, p95, новые поля естественного retry и полная
сверка 14 live-правил оставались открытыми; последующие проверки описаны ниже.
Подробнее — [разбор мониторинга](docs/monitoring-review-2026-09-18.md#доработка-19-сентября).

Проверка **2026-09-24** подтвердила live-retention 14 дней и новые поля
естественного YDB retry. После rollout остались шесть ошибок чтения очереди;
после каждой worker восстанавливался через 12–33 секунды с пустой очередью.
Подробнее — [новый разбор алертов](docs/monitoring-review-2026-09-24.md).

Проверка публикаций **2026-09-27** подтвердила: исправления DOM-кодов, повторы
чтения и корреляция deadline (`069b804`) развёрнуты 25 сентября; восстановление
чтений и deferred worker (`93fdf51`) — 26 сентября. Деплой функции и сайта,
YDB verification и production smoke успешны. Также опубликованы изменения
контента и изображений и первые релизы `v0.1.0` / `v0.1.1`.
[Даты, commits и workflow runs](knowledge-base/monitoring.md#rollout-evidence).
Открыты применение новых настроек Monium, причина длительных задержек,
проверка новой диагностики и восстановления на естественных production-событиях,
p95 и полная сверка live-конфигурации.

Руководство для агентов: [`AGENTS.md`](AGENTS.md).

Короткий технический handoff владельцу: [`docs/operator-handoff.md`](docs/operator-handoff.md).
Продуктовые условия запуска, открытые решения и контентный backlog перенесены
в Personal AI Workspace 2026-09-17. [Канонические заметки и карта переноса](docs/personal-ai-workspace.md#перенесённый-продуктовый-контекст).

## Ближайший порядок работ

Приоритеты и условия допуска к приёму заявок / рекламному трафику каноничны
в плане Workspace **«ZvenFit Estetika — запуск и развитие»**.
[Как найти план](docs/personal-ai-workspace.md#перенесённый-продуктовый-контекст).
Ниже остаются технические задачи и их результаты; они сами по себе не
подтверждают продуктовую или юридическую готовность запуска.

---

## Блокеры запуска

- [x] **Завершить переход GitHub Actions на OIDC/WIF** — production variables настроены, deploy прошёл без постоянных cloud credentials, legacy GitHub Secrets удалены, соответствующие ключи отозваны
  - [x] В Yandex Cloud созданы отдельные verifier/storage SA, Estetika federation и разные `production`/`production-verify` exact-subject credentials; deploy SA лишён YDB-доступа и не имеет folder-level ролей (проверено 2026-08-16)
  - [x] `npm ci` и build jobs не имеют OIDC; credentialed jobs получают только заранее собранные artifacts
  - [x] Live YDB probe использует отдельный verifier SA, а function/storage deploy — отдельный deploy SA
  - [x] Verifier JWT негативно проверяется против deploy SA, а OIDC request variables удаляются до исполнения verifier artifact
  - [x] Object Storage получает одночасовой session key с policy только для `zvenfit-estetika-frontend`; `zvenfit-estetika` и бакеты основного сайта исключены
  - [x] CI негативно проверяет запрет выпуска ключа для runtime SA и запрет доступа session к соседним бакетам
  - [x] Обязательные production secrets/variables прошли preflight; `ASSET_VERSION` остаётся необязательным
  - [x] Первый WIF deploy прошёл; legacy keys отозваны, а ACL site bucket оставляет доступ на запись только storage SA
- [x] **JS-библиотеки в CDN** — обязательные Webflow-зависимости перенесены в `storage.yandexcloud.net/zvenfit-estetika/js/`
  - [x] Зафиксировать `jquery@3.5.1`; ранее загруженные GSAP и ScrollTrigger удалены из runtime и зависимостей после motion-cleanup 2026-08-13
  - [x] Напрямую загрузить jQuery и `webflow.js` в Object Storage без staging и `sync --delete`; URL отвечают HTTP 200, хеши совпадают (2026-08-07)
  - [x] Заменить внешнюю ссылку на jQuery ссылкой на собственный CDN; неиспользуемые GSAP и ScrollTrigger больше не загружаются
  - [x] Удалить неиспользуемый `webflow.js` из `public/404.html`: статической странице не нужны Webflow JS и jQuery
- [x] **Базовые ассеты CDN** — `css/normalize.min.css`, `css/webflow.min.css`, изображения и шрифты уже доступны из бакета; проверено 2026-08-07
- [x] **Подготовить и наполнить бакет сайта** — `dist/` загружен отдельным S3-ключом Estetika; HTML и crawl metadata получили `no-cache`, неизменяемые файлы — длительный кеш
- [x] **Восстановить production за CDN** — главная, форма, пользовательская 404, юридические страницы, robots и sitemap проверены после первого deploy
  - [x] CDN использует кеш источника с fallback `86400`, принудительный browser TTL отключён, а `v` входит в ключ кеша (настроено 2026-08-08)
  - [x] После первого успешного деплоя очищен кеш только CDN-ресурса `estetika.zvenfit.ru`
  - [x] `/`, `/form/`, неизвестный URL с пользовательской 404 и обе юридические страницы проверены 2026-08-13
- [x] **Развернуть облачную функцию и YDB** — отдельно от основного проекта созданы `zvenfit-estetika-leads`, функция, runtime/CI service accounts, resource-level bindings и retry timer; CI только создаёт версии функции, получает рабочий URL и проверяет `LEAD_API_URL` в production-сборке
- [x] **Создать исходный monitoring live state в Monium** — первый этап дал 8 log metrics,
  Telegram/email channels, 13 alerts и 7 operational charts; retry/heartbeat alerts и production
  logs были проверены live. Этот исходный state позже заменён синхронизированным observability
  state из следующего пункта
- [x] **Применить observability после разделения доменов/outbox** — функция задеплоена, display
  names обновлены, exporter log metric/alert созданы, dashboard импортирован со строкой INFO/ERROR
  shortcuts, памяткой **Как читать дашборд**, alert overview и 12 operational charts;
  9 metrics / 14 alerts проверены в live UI,
  drift совпал с Git. Incident-triage графики покрывают storage/outbox и Telegram failures,
  YDB retry/slow query, rate limiter/retry-trigger и Cloud Function throttling.
  Runtime-error alert дополнительно изолирован от функций основного ZvenFit и использует фактическую
  системную серию `service="__serverless-functions__"`
- [x] **Развернуть исправления чтений и deferred worker** — `069b804` опубликован
  25 сентября, `93fdf51` — 26 сентября; deployment jobs и production smoke
  подтверждены [проверкой 27 сентября](knowledge-base/monitoring.md#rollout-evidence).
- [ ] **Завершить согласованный monitoring deferred worker** — проверить применение
  нового metric/alert и 15-ID allowlist, INFO/email/no-repeat у retry/slow;
  подтвердить heartbeat, восстановление чтений и выполнить live drift.
  Деплой функции не применяет Monium JSON и не подтверждает порядок внедрения настроек.
  [Порядок rollout и отката](docs/monitoring.md#согласованный-rollout-и-откат).
- [ ] **Завершить миграцию queue gauge** — после подтверждённого обновления live dashboard и одного
  стабильного production rollout удалить legacy `zvenfit_estetika_telegram_pending_submissions`
- [ ] **Оценить YDB session latency telemetry** — агрегаты session latency отложены;
  развёрнутая доработка 25 сентября использует session traces только для фазы ошибки.
  Проверить её на естественных событиях, сохранив `query_execute` единственным paging-сигналом
- [x] **Проверить synthetic monitoring delivery** — smoke 2026-08-17 дал ожидаемые 6 `Alarm` +
  диагностический `Warning`, 13 отправок завершились `Success`; после выхода точек из окон правила
  вернулись в `OK`, read-only drift snapshot совпал с desired state
- [x] **Подтвердить retention и retry-диагностику после rollout 19 сентября** —
  [проверка 24 сентября](docs/monitoring-review-2026-09-24.md) подтвердила 14 дней
  хранения логов и новые поля естественного `ydb_retry` той версии
- [ ] **Закрыть оставшиеся live-проверки мониторинга** — принять p95
  ([#56](https://github.com/zvenfit/zvenfit-estetika-frontend/issues/56)),
  проверить диагностику и восстановление после rollout 25–26 сентября и выполнить
  полную сверку с текущим desired state (11 log metrics / 15 alerts)
- [x] **Определиться с `www`** — проект постоянно использует только `estetika.zvenfit.ru`; адрес `www.estetika.zvenfit.ru` не поддерживается и не должен добавляться в DNS, TLS, CORS или CI
- **Юридическая готовность форм** — решение о способе согласия, история подтверждения
  реквизитов и открытые вопросы перенесены в [план Workspace](docs/personal-ai-workspace.md#перенесённый-продуктовый-контекст).
  После согласования изменения форм выполняются отдельной технической задачей.
- [x] **Production smoke-тест форм** — маркированные заявка и подписка сохранены в YDB и доставлены
  в Telegram 2026-08-17. После DNS-first failover повторная проверка заявки завершилась
  `status=sent`, `attempts=1`, `last_error=null`; проверка целей Метрики остаётся отдельной задачей
- [x] **Первый коммит и отправка в Git** — репозиторий опубликован в `origin/main`, CI может запускаться
- [ ] **Отозвать старый токен Telegram**, если он когда-либо попадал в экспорт Webflow или HTML

---

## Безопасность и надёжность

- [x] **Надёжное хранение заявок** — заявка или подписка сохраняется в YDB до отправки Telegram; UUID обеспечивает идемпотентность, минутный timer повторяет доставку с lease и backoff
- [x] **Доверенный IP в функции** — `event.requestContext.identity.sourceIp` имеет приоритет над клиентским `X-Forwarded-For`; добавлен тест на поддельный XFF
- [x] **Асинхронная доставка Telegram** — HTTP-запрос завершается после сохранения в YDB; timer обрабатывает до пяти записей, проверяет DNS и резервные IPv4 безопасными `HEAD`-запросами, кэширует здоровый маршрут и не повторяет неоднозначный POST в том же вызове
- [x] **Таймаут клиентских запросов** — обе формы отменяют запрос через 15 секунд и показывают понятное сообщение при timeout/сети
- [ ] **Периметр перед рекламным трафиком** — серверный распределённый rate limit в YDB ограничивает один HMAC-IP пятью отправками за 10 минут; дополнительно закрыть обход функции через инфраструктурный периметр
  - [x] Перенести rate limit из локального `Map` в атомарные primary-key slots YDB; конкурентные вызовы не превышают лимит, исходный IP не хранится
  - [ ] Поставить перед функцией API Gateway + Smart Web Security Advanced Rate Limiter с лимитами на POST по IP и общим аварийным лимитом
  - [ ] Закрыть прямой публичный вызов функции, чтобы Gateway/SWS нельзя было обойти
  - [ ] Настроить бюджет и уведомления расходов
- [ ] **HTTP-заголовки безопасности на Cloud CDN** — статические заголовки ответа на CDN-ресурсе, а не HTML `<meta>` ([документация Yandex Cloud CDN](https://yandex.cloud/ru/docs/cdn/operations/resources/configure-headers)); конфигурация — `scripts/cdn-security-headers.json`, применение — `scripts/configure-cdn-headers.sh`, runbook — `docs/setup.md`
  - Порядок внедрения: сначала обратимые заголовки; HSTS — только после проверки стабильного HTTPS.
  - [x] `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=()`, `Referrer-Policy: strict-origin-when-cross-origin` применены к ресурсу 2026-11-17; распространение по узлам заняло около 20 минут
  - [x] Заголовки проверены `curl -I` для `/`, `/form/`, `/404.html`, `/privacy/`, `/personal-data-processing/` и 404 неизвестного пути (60 запросов без пропусков)
  - [x] `smoke-production` проверяет значения заголовков на этих страницах и падает при расхождении
  - [ ] `Strict-Transport-Security: max-age=31536000` — отложен: ступенчато (`max-age` 300 → 86400 → 604800 → 2592000 → 31536000) после первого автообновления сертификата, см. `docs/setup.md`; пока без `includeSubDomains` и `preload`, потому что отозвать выданный HSTS у браузеров нельзя
  - [ ] **Карта скроллинга Метрики.** 24 ноября 2026 года на главной и на `/form/` открылись страницы и отобразились данные карт кликов и ссылок.
    25 ноября после [релиза v0.5.1](https://github.com/zvenfit/zvenfit-estetika-frontend/releases/tag/v0.5.1) обе страницы загрузились в карте скроллинга с `webvisor:true`. За 19–25 ноября Метрика показала «Не удалось загрузить данные». После повторной попытки слой скроллинга остался пустым на обеих страницах. В момент проверки Яндекс сообщал об ограничениях отчётов «Поведение».
    После восстановления отчётов выбрать период целиком после релиза с подтверждёнными посещениями обоих URL. Для `/` и `/form/` отдельно отметить, появился ли слой скроллинга. [Порядок приёмки](docs/setup.md#карты-яндекс-метрики).
  - [x] **Контроль дрейфа CDN-заголовков** — ежедневный [Site health](.github/workflows/site-health.yml) проверяет по три ответа на каждом из шести URL. Порядок запуска и уведомлений описан в [runbook](docs/setup.md#ежедневная-проверка-сайта).
  - [x] **Оповещение об истечении сертификата** — Site health проверяет сертификат на публичном TLS-соединении и завершается с ошибкой при остатке менее 21 дня.
  - [ ] Низкий приоритет: закрыть прямой доступ к бакету сайта в обход CDN (`*.website.yandexcloud.net`, `storage.yandexcloud.net/<bucket>`) — эти адреса отвечают без заголовков; добавить SRI для jQuery и `webflow.js` (сейчас только у IMask)
- [ ] **Полная Content Security Policy** — вынести исполняемый inline-код, проверить ограничения загрузки ресурсов в `Report-Only` с учётом Метрики и GTM. При включении сохранить согласованную политику встраивания из [ADR-006](docs/decisions/006-metrika-frame-policy.md).
- [x] **Код и контракт monitoring** — Pino/redaction и safe error taxonomy; event counts через 10
  log aggregates; direct OTLP только для outbox gauges/heartbeat; 15 desired alerts, `query_execute` telemetry,
  exporter-failure health, dashboard desired state, строгий drift check и безопасный smoke-скрипт

---

## Формы и доступность

- [x] **Доступность формы заявки** — клавиатура и ARIA для пользовательского select; устранение дублирующихся ID
- [ ] **Согласовать клиентскую и серверную валидацию** — проверять полноту телефона и формат Telegram до отправки, показывать ошибку рядом с конкретным полем
- [x] **Разные сообщения для ошибок API** — отдельно обрабатываются `429`, timeout/сеть, неверные данные и недоступность хранения; ошибка получает фокус
- [x] **Безопасное поведение без JavaScript** — формы используют `method="post"`, скрываются в no-JS и показывают телефон для связи без передачи ПД в URL
- [ ] **Размер интерактивных элементов** — мобильное меню и кнопки формы не меньше 44 px при ширине 375 px
- [x] **`:focus-visible`** для ссылок, кнопок, полей и пользовательского select
- [ ] **Контраст интерфейса** — довести до WCAG AA белый текст на `#bb7a8c` (кнопки и мобильное меню) и `#bb7a8c` на `#efdae0` (активная вкладка услуг)
- [x] **Названия социальных ссылок** — все иконки сохранены и получили доступные имена; WhatsApp, Telegram и Instagram подключены к согласованным адресам
- [x] **Ссылка MAX** — на главной и странице записи указан подтверждённый контакт Нахабинского шоссе, общий для студии и косметологии; иконки видимы
- [ ] **Размеры изображений** — задать `width`/`height` или `aspect-ratio` мобильному логотипу, социальным и другим интерфейсным изображениям, чтобы браузер резервировал место
- [x] **`prefers-reduced-motion`** — необязательные animation/transition и smooth scrolling сокращаются системной настройкой

---

## Производительность

- [ ] **Оптимизировать JS страницы формы** — проверить в браузерах и удалить из `form/index.html` неиспользуемые jQuery и `webflow.js`; интерактивность формы реализована отдельными скриптами
- [x] **Не блокировать разбор HTML vendor-скриптами** — CDN и application scripts переведены на `defer` с сохранением порядка; отложенная загрузка IMask по фокусу остаётся отдельной оптимизацией
- [ ] **Ускорить мобильный LCP** — фон `hero/home-text-bg.webp` обнаруживается только из CSS; предзагрузить его или представить HTML-изображением и повторно измерить после запуска
- [ ] **Адаптивные изображения услуг** — добавить меньшие мобильные варианты и `srcset`/`sizes`; сейчас изображения шириной около 924 px показываются примерно в 348 px
- [ ] **Production Lighthouse/Web Vitals** — повторить измерения после восстановления CDN; локальная диагностика: главная 68/93/100/100, форма 96/93/100/100 (Performance/Accessibility/Best Practices/SEO)
- [ ] **Проверка CDN-зависимостей** — добавить автоматический smoke-тест обязательных публичных URL; текущий `npm test` проверяет структуру `dist/`, но не обнаруживает HTTP 404 внешних ассетов

---

## Юридические страницы и данные

- [ ] **Переверстать юридические документы** — заменить экспорт Cocoa/Word на семантический адаптивный HTML проекта с `lang`, viewport, `<main>`, `<h1>`, читаемой мобильной типографикой и возвратом на сайт; удалить метаданные авторов/редакторов
- **Содержание политики и согласий** — список вопросов и расхождение исходных
  формулировок ведутся в [плане Workspace](docs/personal-ai-workspace.md#перенесённый-продуктовый-контекст).
  Техническая реализация следует только итоговому согласованному требованию.
- [ ] **Ссылка «Cookie и похожие технологии» (DEV-47)** — после публикации документа добавить его адрес в `scripts/snippets/cookie-notice.html`, убрать `aria-disabled` и обновить проверку ссылки в Playwright. Для [#71](https://github.com/zvenfit/zvenfit-estetika-frontend/pull/71) временно согласована неактивная ссылка.
- [ ] **Метаданные юридических страниц** — после перевёрстки добавить корректные title/description/canonical и обновить `lastmod` в sitemap

---

## Полировка и SEO

- [ ] **Сетка логотипов партнёров** — идентифицировать бренды, заменить `partners/brand-01..12.webp` на реальные названия и заполнить содержательные `alt`
- [ ] **Изображение Open Graph** — отдельная картинка 1200×630 для публикаций (сейчас используется webclip-180)
- [x] **Юридические страницы в sitemap** — отдаются из бакета сайта
- [ ] **Внешние ссылки** — добавить `rel="noopener noreferrer"` ссылкам с `target="_blank"`
- [x] **IMask** — `imask@7.6.1` зафиксирован в зависимостях и опубликован в собственном CDN с длительным кешированием; HTML использует SRI и сохраняет функциональный fallback без маски

---

## Конверсия и контент

Канонический список продуктовых улучшений и необходимых материалов находится
в [плане Workspace](docs/personal-ai-workspace.md#перенесённый-продуктовый-контекст).
Там сохранены все восемь исходных пунктов и их незакрытое состояние на момент
переноса; здесь отдельная копия их статусов не ведётся.

### Техническая аналитика

- [ ] **Цели Метрики** — переключить теги GTM на `form_submitted` с фильтром `form_type` по [инструкции](docs/form-analytics.md), проверить цели и UTM в интерфейсе Метрики

---

## Инфраструктура и удобство разработки

- [x] `AGENTS.md` и `.cursor/rules/`
- [x] `upload/` для сырого экспорта Webflow (раньше `export/`)
- [x] `scripts/structured-data.config.json` как единый источник SEO-данных
- [x] `npm run lint:public` и шаг линтера в CI
- [x] Модульные тесты валидации и безопасности облачной функции + шаг тестов в CI
- [x] Самостоятельный TypeScript-пакет Cloud Function: тонкий `src/index.ts`, модульная реализация, strict typecheck, colocated-тесты и чистый CommonJS runtime-архив
- [x] Детерминированная проверка артефакта сборки (`npm run test:build` / `scripts/check-build.cjs`)
- [x] Локальные скриншотные тесты Playwright для десктопа, планшета и телефона (эталоны исключены из Git)
- [x] UTM-атрибуция на клиенте и в функции + инструкция для маркетинга
- [x] Сборка добавляет Метрику, UTM, Open Graph и JSON-LD
- [x] Статические `public/robots.txt` и `public/sitemap.xml`, обновляемые вручную
- [x] Семантические пути изображений (`logo/`, `hero/`, `why-us/`, `services/`, `apparatus/`, `partners/` и другие)
- [x] Переписывание CSS-ссылок `url(../images|fonts)` на CDN при сборке
- [x] **Компактный `public/`** — изображения, шрифты и сторонние CSS не попадают в `dist/`; `public/js/webflow.js` остаётся версионируемым источником CDN-файла без локального staging
- [x] **Разделить CI-проверки и деплой** — lint/typecheck/unit/artifact/monitoring/build выполняются в независимом `quality-checks`; деплой зависит от его успеха
- [x] **Проверка конфигурации CI** — отдельный production preflight валидирует обязательные secrets/variables без печати значений
- [x] **Production smoke-тест в CI** — после деплоя read-only запросами проверяются страницы, 404, robots, URL функции и OPTIONS/CORS; отсутствующие security headers пока выводятся предупреждением
- [x] **Регулярный паритет с `zvenfit-frontend`** — baseline commit, локальная проверка, еженедельный workflow и инструкция аудита без слепого копирования UI

---

## Продуктовые отличия от `zvenfit-frontend`

Продуктовые ограничения и необязательные возможности перенесены в карточку
**«Сайт ZvenFit Estetika» (`PROD-002`)**.
[Как найти карточку](docs/personal-ai-workspace.md#перенесённый-продуктовый-контекст).
Инженерный паритет контролируется по [`docs/upstream-parity.md`](docs/upstream-parity.md).
Технические различия остаются здесь:

- [ ] **Система маркеров сниппетов для 26 страниц** — избыточна для трёх страниц; текущая сборка вставляет данные перед `</head>`
- [ ] **Prettier и тяжёлый набор ESLint** — в основном сайте есть правила TS/React, здесь используется минимальный `eslint:recommended`

Перенос jQuery в собственный CDN больше не относится к необязательному паритету: `webflow.js` использует `window.jQuery`, поэтому эта работа включена в блокеры запуска.

---

## Выполнено

- [x] Ссылки на CDN `zvenfit-estetika/` зафиксированы в `public/`
- [x] CI загружает полный `dist/` в бакет сайта, HTML — с `no-cache`
- [x] Юридические документы опубликованы по чистым URL `/privacy/` и `/personal-data-processing/`; старые `.html`-адреса перенаправляются с HTTP 301
- [x] Telegram-обработчик поддерживает заявки, рассылку и блок UTM в сообщении
- [x] Страница `404.html` закрыта от индексации

---

## Чек-лист перед релизом

- [x] Все этапы `npm test` прошли через reviewed runner: линтер, strict TypeScript, 73 unit-теста Cloud Function, проверка CommonJS-артефакта, 45 contract-тестов CI/monitoring/parity/smoke и production-сборка с performance budget; отдельно прошёл diff-check (проверено 2026-09-19)
- [ ] Повторно подтвердить `npm run test:visual`: 19 сентября сценарии не выполнены из-за отсутствия требуемого Chromium Headless Shell Playwright; исторически 27 сценариев для desktop, tablet и mobile прошли 2026-08-13
- [x] Заявка и рассылка проверены с тестовой UTM-разметкой: YDB и Telegram `sent` (2026-08-17)
- [x] Метрика загружается в продакшен-сборке с числовым `YANDEX_METRIKA_ID` (проверено без вывода значения 2026-08-13)
- [x] Все 78 уникальных CDN-ассетов текущей production-сборки, включая IMask, изображения, WOFF2, CSS и JS, отвечают HTTP 200 (проверено 2026-08-08)
