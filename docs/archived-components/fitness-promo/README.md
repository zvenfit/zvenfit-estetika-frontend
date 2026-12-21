# Промоблок фитнес-клуба

Сохранены разметка и стили промоблока с главной страницы сайта ZvenFit Estetika.
Исходный URL фотографии на CDN — `https://storage.yandexcloud.net/zvenfit-estetika/images/cross-promo/fitness-gym.webp`.

Промоблок использует общие стили сайта, в том числе `.main-wrap`, `.about-txt-wrap`,
`.button`, переменные цветов и радиусов, а также общие классы из Webflow CSS.

## Восстановление

1. В [главной странице](../../../public/index.html) вставьте содержимое
   [fitness-promo.html](fitness-promo.html) после `.divider`, который стоит
   перед `.activity`. Между вставленным контейнером и `.activity` добавьте
   второй `<div class="divider"></div>`.
2. В [таблице стилей сайта](../../../public/css/zvenfit-kosmetologiya.webflow.css)
   верните базовые правила из [fitness-promo.css](fitness-promo.css) перед
   базовым правилом `.activity`. Верните адаптивные правила перед `.activity`
   внутри соответствующих медиазапросов `max-width: 991px`, `max-width: 767px`
   и `max-width: 479px`. Правило `order: 1` для Webflow ID изображения вставьте
   после `#w-node-_08c217d5-888f-98bb-b5d2-f04cceb43157-f1f86170` внутри отдельного
   медиазапроса `max-width: 991px`.
3. В [ui-polish.js](../../../public/js/ui-polish.js) верните `'.fitness-block'`
   и `'.fitness .image-3'` в список селекторов `revealTargets` перед
   `'.activity-block'`.
4. Обновите [проверку сборки](../../../scripts/check-build.cjs) под восстановленную
   разметку. Она должна находить один промоблок со ссылкой на клуб и по одному
   разделителю с каждой стороны. Запустите `npm run test:build` и проверьте
   размер CSS и всего сайта во всех трёх режимах сборки.
