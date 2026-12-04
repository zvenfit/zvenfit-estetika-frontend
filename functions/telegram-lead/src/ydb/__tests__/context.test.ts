import assert from 'node:assert/strict';
import test from 'node:test';

import { buildMessage } from '../../telegram/delivery';
import { _private } from '../context';

const leadRow = {
  notification_id: 'lead-id',
  aggregate_id: 'lead-id',
  created_at: new Date('2026-08-17T10:00:00.000Z'),
  kind: 'lead_created',
  attempts: 1,
};
const leadPayload = {
  name: 'Тестовая заявка',
  phone: '+79991234567',
  contact_method: 'Telegram',
  telegram_username: '@test_lead',
};

test('unwraps the first YDB result set', () => {
  assert.deepEqual(_private.firstResultSet([[{ id: 'one' }], [{ id: 'two' }]]), [{ id: 'one' }]);
  assert.deepEqual(_private.firstResultSet(undefined), []);
});

test('preserves queued lead attribution in the Telegram message', () => {
  const notification = _private.rowToClaimedNotification({
    ...leadRow,
    payload_json: JSON.stringify({
      ...leadPayload,
      utm: {
        utm_source: 'yandex',
        utm_medium: 'cpc',
        utm_campaign: 'cosmetology_brand',
        yclid: 'click-123456',
      },
    }),
  });

  assert.deepEqual(buildMessage(notification).split('\n').slice(-6), [
    '---',
    'Маркировка:',
    'source: yandex',
    'medium: cpc',
    'campaign: cosmetology_brand',
    'yclid: click-123456',
  ]);
});

test('omits the attribution block when the queued lead has no valid tags', () => {
  const invalidUtm = {
    utm_source: '  ',
    utm_medium: 42,
    utm_campaign: false,
    yclid: { id: 'click-123456' },
    unknown: 'ignored',
  };

  for (const utm of [undefined, null, {}, [], 42, 'invalid JSON', invalidUtm]) {
    const notification = _private.rowToClaimedNotification({
      ...leadRow,
      payload_json: JSON.stringify({ ...leadPayload, utm }),
    });

    assert.doesNotMatch(buildMessage(notification), /Маркировка:/, `utm: ${JSON.stringify(utm)}`);
  }
});

test('preserves valid newsletter attribution from nested and stringified JSON', () => {
  const tags = { utm_source: 'newsletter-banner', utm_medium: ['invalid'] };

  for (const utm of [tags, JSON.stringify(tags)]) {
    const notification = _private.rowToClaimedNotification({
      notification_id: 'request-id',
      aggregate_id: 'request-id',
      created_at: new Date('2026-08-17T10:00:00.000Z'),
      kind: 'newsletter_subscription_requested',
      payload_json: JSON.stringify({ phone: '+79991234567', utm }),
      attempts: 1,
    });

    assert.deepEqual(buildMessage(notification).split('\n').slice(-3), [
      '---',
      'Маркировка:',
      'source: newsletter-banner',
    ]);
  }
});

test('maps legacy pending newsletter outbox rows to the safe request notification kind', () => {
  const notification = _private.rowToClaimedNotification({
    notification_id: 'request-id',
    aggregate_id: '+79991234567',
    created_at: new Date('2026-08-17T10:00:00.000Z'),
    kind: 'newsletter_opted_in',
    payload_json: JSON.stringify({ phone: '+79991234567', utm: {} }),
    attempts: 1,
  });

  assert.equal(notification.kind, 'newsletter_subscription_requested');
  assert.equal(notification.notificationId, 'request-id');
});
