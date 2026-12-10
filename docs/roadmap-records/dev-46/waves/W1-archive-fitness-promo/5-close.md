# W1 — Закрытие DEV-46

> Feature: [dev-46](../../CURRENT_STATE.md)
> Wave: W1-archive-fitness-promo
> Date: 2026-12-10
> Status: APPROVED (by ishbnv, 2026-12-10, sha256:d675ed75a2a6)  

Главная собрана без промоблока фитнес-клуба. Между оборудованием и рассылкой один разделитель. Исходный HTML, собственные стили и инструкция по возврату находятся в [архиве](../../../../archived-components/fitness-promo/README.md).

## Прогон исполнителя

`DONE`, 0 из 5 неуспешных запусков основной команды, код возврата 0. Команда проверила статическую сборку в трёх режимах.

```bash
PYTHONDONTWRITEBYTECODE=1 python3 scripts/check.py --execute-reviewed 880175790a14a767b482b9541603b42ac5c931263490187abab1f4f26e96e0b0 --check build --allow-writes
```

```text
NOTICE: acknowledgements do not provide OS, container or network sandboxing; detached descendants are not contained.
RUN build: argv hidden; reviewed contract digest=880175790a14a767b482b9541603b42ac5c931263490187abab1f4f26e96e0b0
[CHECK OUTPUT]
[CHECK OUTPUT] > zvenfit-estetika-frontend@0.1.0 test:build
[CHECK OUTPUT] > node scripts/test-build.cjs
[CHECK OUTPUT]
[CHECK OUTPUT] build-static: legal CSS -> css/legal-documents.min.css (13590 -> 10863 bytes)
[CHECK OUTPUT] build-static: css/zvenfit-kosmetologiya.webflow.css -> css/zvenfit-kosmetologiya.webflow.min.css (42354 -> 33081 bytes)
[CHECK OUTPUT] build-static: injected analytics + UTM into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected Open Graph into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected structured data into 2 HTML file(s)
[CHECK OUTPUT] build-static: GTM=disabled (NODE_ENV=development)
[CHECK OUTPUT] build-static: LEAD_API_URL=https://example.invalid/lead (NODE_ENV=development)
[CHECK OUTPUT] build-static: ASSET_VERSION=test
[CHECK OUTPUT] build-static: assets CDN (source HTML): https://storage.yandexcloud.net/zvenfit-estetika
[CHECK OUTPUT] build-static: pages=/404.html, /form/, /, /personal-data-processing/, /privacy/
[CHECK OUTPUT] build-static: copied public/ -> dist/ (site assets only in dist/)
[CHECK OUTPUT] check-build: OK (23 dist files)
[CHECK OUTPUT] performance-budget: OK (dist 309069/313000 B, CSS 33081/35000 B, JS 30714/32000 B, 9 initial service images)
[CHECK OUTPUT] build-static: legal CSS -> css/legal-documents.min.css (13590 -> 10863 bytes)
[CHECK OUTPUT] build-static: css/zvenfit-kosmetologiya.webflow.css -> css/zvenfit-kosmetologiya.webflow.min.css (42354 -> 33081 bytes)
[CHECK OUTPUT] build-static: injected analytics + UTM into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected Open Graph into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected structured data into 2 HTML file(s)
[CHECK OUTPUT] build-static: GTM=disabled (NODE_ENV=staging)
[CHECK OUTPUT] build-static: LEAD_API_URL=https://example.invalid/lead (NODE_ENV=staging)
[CHECK OUTPUT] build-static: ASSET_VERSION=test
[CHECK OUTPUT] build-static: assets CDN (source HTML): https://storage.yandexcloud.net/zvenfit-estetika
[CHECK OUTPUT] build-static: pages=/404.html, /form/, /, /personal-data-processing/, /privacy/
[CHECK OUTPUT] build-static: copied public/ -> dist/ (site assets only in dist/)
[CHECK OUTPUT] check-build: OK (23 dist files)
[CHECK OUTPUT] performance-budget: OK (dist 309069/313000 B, CSS 33081/35000 B, JS 30714/32000 B, 9 initial service images)
[CHECK OUTPUT] build-static: legal CSS -> css/legal-documents.min.css (13590 -> 10863 bytes)
[CHECK OUTPUT] build-static: css/zvenfit-kosmetologiya.webflow.css -> css/zvenfit-kosmetologiya.webflow.min.css (42354 -> 33081 bytes)
[CHECK OUTPUT] build-static: injected analytics + UTM into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected Open Graph into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected structured data into 2 HTML file(s)
[CHECK OUTPUT] build-static: GTM=preserved from HTML (NODE_ENV=production)
[CHECK OUTPUT] build-static: LEAD_API_URL=https://example.invalid/lead (NODE_ENV=production)
[CHECK OUTPUT] build-static: ASSET_VERSION=test
[CHECK OUTPUT] build-static: assets CDN (source HTML): https://storage.yandexcloud.net/zvenfit-estetika
[CHECK OUTPUT] build-static: pages=/404.html, /form/, /, /personal-data-processing/, /privacy/
[CHECK OUTPUT] build-static: copied public/ -> dist/ (site assets only in dist/)
[CHECK OUTPUT] check-build: OK (23 dist files)
[CHECK OUTPUT] performance-budget: OK (dist 310433/313000 B, CSS 33081/35000 B, JS 30714/32000 B, 9 initial service images)
PASS build
SUMMARY: failures=0 skipped=0 executed=1
```

Архивные файлы `fitness-promo.html`, `fitness-promo.css` и `README.md` добавлены. Изменены `public/index.html`, `public/css/zvenfit-kosmetologiya.webflow.css` и `public/js/ui-polish.js`.

## Контрольный прогон оркестратора

2026-12-10, та же команда, код возврата 0. Результат совпал с прогоном исполнителя.

```text
NOTICE: acknowledgements do not provide OS, container or network sandboxing; detached descendants are not contained.
RUN build: argv hidden; reviewed contract digest=880175790a14a767b482b9541603b42ac5c931263490187abab1f4f26e96e0b0
[CHECK OUTPUT]
[CHECK OUTPUT] > zvenfit-estetika-frontend@0.1.0 test:build
[CHECK OUTPUT] > node scripts/test-build.cjs
[CHECK OUTPUT]
[CHECK OUTPUT] build-static: legal CSS -> css/legal-documents.min.css (13590 -> 10863 bytes)
[CHECK OUTPUT] build-static: css/zvenfit-kosmetologiya.webflow.css -> css/zvenfit-kosmetologiya.webflow.min.css (42354 -> 33081 bytes)
[CHECK OUTPUT] build-static: injected analytics + UTM into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected Open Graph into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected structured data into 2 HTML file(s)
[CHECK OUTPUT] build-static: GTM=disabled (NODE_ENV=development)
[CHECK OUTPUT] build-static: LEAD_API_URL=https://example.invalid/lead (NODE_ENV=development)
[CHECK OUTPUT] build-static: ASSET_VERSION=test
[CHECK OUTPUT] build-static: assets CDN (source HTML): https://storage.yandexcloud.net/zvenfit-estetika
[CHECK OUTPUT] build-static: pages=/404.html, /form/, /, /personal-data-processing/, /privacy/
[CHECK OUTPUT] build-static: copied public/ -> dist/ (site assets only in dist/)
[CHECK OUTPUT] check-build: OK (23 dist files)
[CHECK OUTPUT] performance-budget: OK (dist 309069/313000 B, CSS 33081/35000 B, JS 30714/32000 B, 9 initial service images)
[CHECK OUTPUT] build-static: legal CSS -> css/legal-documents.min.css (13590 -> 10863 bytes)
[CHECK OUTPUT] build-static: css/zvenfit-kosmetologiya.webflow.css -> css/zvenfit-kosmetologiya.webflow.min.css (42354 -> 33081 bytes)
[CHECK OUTPUT] build-static: injected analytics + UTM into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected Open Graph into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected structured data into 2 HTML file(s)
[CHECK OUTPUT] build-static: GTM=disabled (NODE_ENV=staging)
[CHECK OUTPUT] build-static: LEAD_API_URL=https://example.invalid/lead (NODE_ENV=staging)
[CHECK OUTPUT] build-static: ASSET_VERSION=test
[CHECK OUTPUT] build-static: assets CDN (source HTML): https://storage.yandexcloud.net/zvenfit-estetika
[CHECK OUTPUT] build-static: pages=/404.html, /form/, /, /personal-data-processing/, /privacy/
[CHECK OUTPUT] build-static: copied public/ -> dist/ (site assets only in dist/)
[CHECK OUTPUT] check-build: OK (23 dist files)
[CHECK OUTPUT] performance-budget: OK (dist 309069/313000 B, CSS 33081/35000 B, JS 30714/32000 B, 9 initial service images)
[CHECK OUTPUT] build-static: legal CSS -> css/legal-documents.min.css (13590 -> 10863 bytes)
[CHECK OUTPUT] build-static: css/zvenfit-kosmetologiya.webflow.css -> css/zvenfit-kosmetologiya.webflow.min.css (42354 -> 33081 bytes)
[CHECK OUTPUT] build-static: injected analytics + UTM into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected Open Graph into 2 HTML file(s)
[CHECK OUTPUT] build-static: injected structured data into 2 HTML file(s)
[CHECK OUTPUT] build-static: GTM=preserved from HTML (NODE_ENV=production)
[CHECK OUTPUT] build-static: LEAD_API_URL=https://example.invalid/lead (NODE_ENV=production)
[CHECK OUTPUT] build-static: ASSET_VERSION=test
[CHECK OUTPUT] build-static: assets CDN (source HTML): https://storage.yandexcloud.net/zvenfit-estetika
[CHECK OUTPUT] build-static: pages=/404.html, /form/, /, /personal-data-processing/, /privacy/
[CHECK OUTPUT] build-static: copied public/ -> dist/ (site assets only in dist/)
[CHECK OUTPUT] check-build: OK (23 dist files)
[CHECK OUTPUT] performance-budget: OK (dist 310433/313000 B, CSS 33081/35000 B, JS 30714/32000 B, 9 initial service images)
PASS build
SUMMARY: failures=0 skipped=0 executed=1
```

Проверка содержимого `dist/` по техническому заданию, код возврата 0.

```text
dist promo absence: PASS (5 HTML pages; no promo markers in HTML/CSS/JS; archive files preserved)
```

Сверка восстановления из архива выполнена в памяти с базовым коммитом `0d354a5d14a3893d88d1a420189617ebc977272f`, код возврата 0.

```text
archive source comparison: PASS (restored HTML, CSS and JS are byte-identical to base commit)
```

Chromium загрузил собранные HTML и CSS через перехват запросов. Проверки на двух ширинах прошли, код возврата 0.

```text
home divider smoke: PASS at 1440px (150px)
home divider smoke: PASS at 390px (70px)
```

## Доказательства по анализу рисков

| Банк | Проверка | Результат |
| :--- | :--- | :--- |
| B2 | `dist promo absence` | PASS |
| K1 | `archive source comparison` | PASS |
| K1 | `home divider smoke` | PASS |
| P1 | `build` с `check-build` и `performance-budget` | PASS в development, staging и production |

## Самопроверка

- План, анализ рисков и техническое задание одобрены пользователем.
- В [отчёте](4-review.md) три итоговых вердикта `APPROVED`. Отпечаток рабочей копии до и после ревью совпал.
- Контрольные проверки завершились с кодом 0. Их вывод приведён выше.
- [Граничные проверки](../../ledger/boundary-tests.md), [публичные изменения](../../ledger/public-surface-changes.md) и [бюджеты сборки](../../ledger/performance-budgets.md) записаны.
- `git diff --check` прошёл. Рабочая копия содержит файлы установки Wave Harness, артефакты волны и шесть файлов DEV-46.

## Воспроизводимая сверка восстановления

```bash
PYTHONDONTWRITEBYTECODE=1 python3 - <<'PY'
from pathlib import Path
from subprocess import check_output

base = "0d354a5d14a3893d88d1a420189617ebc977272f"
archive = Path("docs/archived-components/fitness-promo")

def swap(source, anchor, replacement):
    assert source.count(anchor) == 1, anchor
    return source.replace(anchor, replacement, 1)

def check(path, restored):
    assert restored.encode("utf-8") == check_output(["git", "show", f"{base}:{path}"]), path

html = "public/index.html"
activity = '  <div class="w-layout-blockcontainer activity w-container">\n'
fragment = (archive / "fitness-promo.html").read_text(encoding="utf-8")
divider = '  <div class="divider"></div>\n'
restored_html = swap(Path(html).read_text(encoding="utf-8"), activity, fragment + divider + activity)
check(html, restored_html)

css = "public/css/zvenfit-kosmetologiya.webflow.css"
base_css, at_991, at_767, at_479, webflow_css = (
    (archive / "fitness-promo.css").read_text(encoding="utf-8").rstrip().split("\n\n@media screen and ")
)
active_css = Path(css).read_text(encoding="utf-8")
restored_css = swap(active_css, "\n.activity {\n", "\n" + base_css + "\n\n.activity {\n")
for rules, max_width in [(at_991, 640), (at_767, 480), (at_479, 350)]:
    declarations = rules.split(" {\n", 1)[1].removesuffix("\n}")
    anchor = "  .activity {\n" + f"    max-width: {max_width}px;\n"
    restored_css = swap(restored_css, anchor, declarations + "\n\n" + anchor)

neighbor = "  #w-node-_08c217d5-888f-98bb-b5d2-f04cceb43157-f1f86170 {\n    grid-area: span 1 / span 1 / span 1 / span 1;\n  }\n}"
webflow_rule = webflow_css.split(" {\n", 1)[1].removesuffix("\n}")
restored_css = swap(restored_css, neighbor, neighbor.removesuffix("}") + "\n" + webflow_rule + "\n}")
check(css, restored_css)

js = "public/js/ui-polish.js"
animation_anchor = "    '.activity-block',\n"
animation_selectors = "    '.fitness-block',\n    '.fitness .image-3',\n"
restored_js = swap(Path(js).read_text(encoding="utf-8"), animation_anchor, animation_selectors + animation_anchor)
check(js, restored_js)

print("archive source comparison: PASS (restored HTML, CSS and JS are byte-identical to base commit)")
PY
```
