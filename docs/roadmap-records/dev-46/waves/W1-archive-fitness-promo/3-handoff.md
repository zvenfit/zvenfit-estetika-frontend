# W1 — Техническое задание

> Feature: [dev-46](../../CURRENT_STATE.md)  
> Wave: W1-archive-fitness-promo  
> Date: 2026-12-10  
> Status: APPROVED (by ishbnv, 2026-12-10, sha256:4d08a9091e79)  
> Author: AI Handoff Architect  
> Target: AI Implementer

## Изменения

Рабочая папка — корень `zvenfit-estetika-frontend`. Ветка `fix/dev-46-remove-fitness-promo`. Исходное состояние для сравнения — `0d354a5d14a3893d88d1a420189617ebc977272f`. Изменения установки Wave Harness уже находятся в рабочей копии.

| Путь | Действие |
| :--- | :--- |
| `public/index.html` | Перенести весь контейнер с классом `fitness` из участка между оборудованием и рассылкой. Убрать один из двух примыкающих `.divider`. В исходном HTML контейнер находится на строках 437–448. |
| `public/css/zvenfit-kosmetologiya.webflow.css` | Перенести базовые правила `.fitness`, `.fitness-block` и `.image-3`, все их варианты в медиазапросах с `max-width` 991, 767 и 479 px и правило `#w-node-_765e98da-ab8d-6a29-ed7f-12316278f9a2-f1f86170` с `order: 1` внутри медиазапроса 991 px. Сохранить соседнее правило `#w-node-_08c217d5-888f-98bb-b5d2-f04cceb43157-f1f86170` в исходном CSS. |
| `public/js/ui-polish.js` | Убрать `'.fitness-block'` и `'.fitness .image-3'` из массива селекторов `revealTargets`. |
| `docs/archived-components/fitness-promo/fitness-promo.html` | Сохранить полный HTML-фрагмент контейнера. Сохранить классы, исходный текст, ссылку клуба, Webflow ID и URL изображения на CDN. |
| `docs/archived-components/fitness-promo/fitness-promo.css` | Сохранить перечисленные правила с исходными объявлениями, условиями медиазапросов и относительным порядком. |
| `docs/archived-components/fitness-promo/README.md` | Описать, как вернуть фрагмент после разделителя перед `.activity`, вставить второй `.divider` между фрагментом и `.activity`, вернуть базовые и адаптивные правила и восстановить два селектора `revealTargets`. Указать оригинальный URL изображения и зависимость от общих стилей сайта, в частности `.main-wrap`, `.about-txt-wrap`, `.button` и Webflow CSS. |

Граница изменений — собственные HTML, CSS и JS промоблока. Общие правила страницы, конфигурация сборки, CDN и маршруты принадлежат существующему сайту. `scripts/build-static.cjs` берёт исходники из `public/`, поэтому каталог архива не требует настройки исключений. Изменения применяются к рабочей копии, на закрытие волны действует G3.

## Verification Commands

Основная команда для implementer, QA и контрольного прогона. Она оставляет production-сборку в `dist/`.

```bash
PYTHONDONTWRITEBYTECODE=1 python3 scripts/check.py --execute-reviewed 880175790a14a767b482b9541603b42ac5c931263490187abab1f4f26e96e0b0 --check build --allow-writes
```

### dist promo absence

После успешной сборки проверить набор страниц, отсутствие следов промоблока и наличие трёх архивных файлов.

```bash
python3 - <<'PY'
import re
from pathlib import Path

dist = Path("dist")
archive = Path("docs/archived-components/fitness-promo")
archive_files = {"fitness-promo.html", "fitness-promo.css", "README.md"}
pages = {path.relative_to(dist).as_posix() for path in dist.rglob("*.html")}
assert pages == {
    "index.html", "form/index.html", "404.html",
    "privacy/index.html", "personal-data-processing/index.html",
}, pages
for name in sorted(archive_files):
    assert (archive / name).stat().st_size > 0, name

promo = re.compile(
    r"(?<![\w-])(?:fitness(?:-block)?|image-3)(?![\w-])"
    r"|fitness-gym\.webp|765e98da-ab8d-6a29-ed7f-12316278f9a2"
    r"|https?://(?:www\.)?zvenfit\.ru(?=[/\"'<>\s?#]|$)"
    r"|перейти на сайт нашего зала",
    re.IGNORECASE,
)
for path in sorted(dist.rglob("*")):
    assert path.name not in {"fitness-promo", "archived-components", "fitness-promo.html", "fitness-promo.css"}, path
    if path.is_file() and path.suffix in {".html", ".css", ".js"}:
        match = promo.search(path.read_text(encoding="utf-8"))
        assert match is None, f"{path}: {match.group()}"

print("dist promo absence: PASS (5 HTML pages; no promo markers in HTML/CSS/JS; archive files preserved)")
PY
```

### archive source comparison

При ревью сверить архив с `git show 0d354a5:public/index.html` и `git show 0d354a5:public/css/zvenfit-kosmetologiya.webflow.css`. Сверить все базовые и адаптивные правила, сохранённые объявления, исходный Webflow ID, ссылки и шаги восстановления. Убедиться в наличии соседнего CSS-правила, указанного в карте файлов.

### home divider smoke

При контрольном прогоне использовать локальный Playwright Chromium. Тест загружает собранный HTML и локальную таблицу стилей, блокирует внешние запросы и проверяет только стык секций и отсутствие разметки промоблока.

```bash
node - <<'JS'
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { chromium } = require('@playwright/test');

const html = readFileSync('dist/index.html', 'utf8');
const css = readFileSync('dist/css/zvenfit-kosmetologiya.webflow.min.css', 'utf8');
const origin = 'https://dev-46.test';
const resources = new Map([
  ['/', { contentType: 'text/html; charset=utf-8', body: html }],
  ['/css/zvenfit-kosmetologiya.webflow.min.css', { contentType: 'text/css; charset=utf-8', body: css }],
]);

async function main() {
  const browser = await chromium.launch({ timeout: 10000 });
  try {
    const page = await browser.newPage({ javaScriptEnabled: false });
    page.setDefaultTimeout(10000);
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      const resource = url.origin === origin && resources.get(url.pathname);
      return resource ? route.fulfill(resource) : route.abort();
    });
    for (const [width, dividerHeight] of [[1440, '150px'], [390, '70px']]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(origin, { waitUntil: 'load' });
      assert.equal(await page.locator('.fitness, .fitness-block, .image-3').count(), 0);
      const layout = await page.locator('.activity').evaluate((activity) => {
        const divider = activity.previousElementSibling;
        return {
          divider: divider.matches('.divider'),
          followsEquipment: divider.previousElementSibling.matches('.equipment-mobile'),
          height: getComputedStyle(divider).height,
        };
      });
      assert.deepEqual(layout, { divider: true, followsEquipment: true, height: dividerHeight });
      console.log('home divider smoke: PASS at ' + width + 'px (' + dividerHeight + ')');
    }
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
JS
```

В macOS sandbox может блокировать запуск Chromium через Mach port. В этом случае для браузерной проверки нужен разрешённый локальный запуск. Основная проверка сборки и проверка содержимого `dist/` работают в штатном sandbox.
