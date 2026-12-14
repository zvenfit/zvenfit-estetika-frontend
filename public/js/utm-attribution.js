export const profile = JSON.parse(document.getElementById('zvenfit-cookie-profile')?.textContent ?? null);
export const consent = window.__ZVENFIT_COOKIE_CONSENT;
const key = 'zvenfit_estetika_attribution_v2';
const mandatory = ['utm_source', 'utm_medium', 'utm_campaign'];
const fields = [...mandatory, 'utm_term', 'utm_content'];
const ttl = profile?.attributionTtlDays * 86400000;
let capturedFor, fallback, expiry;
let firstNotification = true;
const restored = ['reload', 'back_forward'].includes(performance.getEntriesByType('navigation')[0]?.type);

function recheck() {
  const grant = consent.getGrant();
  return grant && stored(grant);
}

function approved(params) {
  return params && profile.campaigns.some(campaign => mandatory.every(key => campaign[key] === params[key]) &&
    Object.entries(params).every(([key, value]) => Object.hasOwn(campaign, key) && campaign[key] === value));
}

export function readCampaign(grant) {
  if (!grant || consent?.getGrant() !== grant || profile.utmTarget === 'off') {
    return null;
  }
  const search = new URLSearchParams(location.search);
  const params = {};
  for (const field of fields) {
    const values = search.getAll(field);
    if (values.length > 1) {
      return null;
    }
    if (values.length) {
      params[field] = values[0];
    }
  }
  return approved(params) ? params : null;
}

function stored(grant) {
  clearTimeout(expiry);
  try {
    if (profile.utmTarget !== 'lead-api') {
      localStorage.removeItem(key);
      return null;
    }
    const raw = localStorage.getItem(key);
    const record = JSON.parse(raw);
    const now = Date.now();
    if (!Number.isSafeInteger(record?.consentAt) || record.consentAt > grant.decidedAt ||
        !Number.isSafeInteger(record.capturedAt) || record.capturedAt > now) {
      return null;
    }
    const left = record.capturedAt + ttl - now;
    if (left <= 0) {
      if (consent.getGrant() === grant && localStorage.getItem(key) === raw) {
        localStorage.removeItem(key);
      }
      return null;
    }
    expiry = setTimeout(recheck, Math.min(left, 2 ** 31 - 1));
    if (record.version === profile.version && record.consentAt === grant.decidedAt &&
        record.capturedAt >= grant.decidedAt && approved(record.params)) {
      return record;
    }
  } catch { /* No usable record. */ }
  return null;
}

function capture(_choice, grant, acceptedHere) {
  const enteredWithGrant = firstNotification && !restored;
  firstNotification = false;
  if (!grant) {
    clearTimeout(expiry);
    fallback = null;
    return;
  }
  const previous = stored(grant);
  if (profile.utmTarget !== 'lead-api' || grant.decidedAt === capturedFor) {return;}
  capturedFor = grant.decidedAt;
  const params = acceptedHere || enteredWithGrant ? readCampaign(grant) : null;
  if (!params || fields.every(key => params[key] === previous?.params[key])) {
    return;
  }
  const record = { version: profile.version, consentAt: grant.decidedAt, capturedAt: Date.now(), params };
  try {
    localStorage.setItem(key, JSON.stringify(record));
    if (stored(grant)?.capturedAt === record.capturedAt) {
      return;
    }
  } catch { /* Keep the source in this document. */ }
  fallback = record;
}

function forForm(grant) {
  if (!grant || profile?.utmTarget !== 'lead-api' || consent?.getGrant() !== grant) {
    return null;
  }
  const record = stored(grant);
  const latest = fallback && (!record || fallback.capturedAt > record.capturedAt) ? fallback : record;
  return latest && Date.now() - latest.capturedAt < ttl ? { ...latest.params } : null;
}

window.__ZVENFIT_ATTRIBUTION = Object.freeze({ forForm });
if (consent) {
  consent.subscribe(capture);
  addEventListener('storage', event => {
    if (event.key === key || event.key === null) {
      recheck();
    }
  });
  document.addEventListener('visibilitychange', recheck);
}
