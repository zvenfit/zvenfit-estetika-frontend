'use strict';

const fs = require('fs');
const path = require('path');

const { runBuild } = require('./build-static.cjs');

const rootDir = path.join(__dirname, '..');
const buildInputs = new Set(['cookie-consent.config.json', 'structured-data.config.json', 'build-static.cjs']);

const DEBOUNCE_MS = 200;

let debounceTimer;
let isBuilding = false;
let rebuildQueued = false;

function runBuildSafely(trigger) {
  if (isBuilding) {
    rebuildQueued = true;
    return;
  }

  isBuilding = true;
  console.log(`[watch-static] rebuild${trigger ? `: ${trigger}` : ''}`);

  try {
    runBuild();
    console.log('[watch-static] ready — refresh browser');
  } catch (error) {
    console.error('[watch-static] build failed:', error.message);
  } finally {
    isBuilding = false;
    if (rebuildQueued) {
      rebuildQueued = false;
      scheduleRebuild('queued changes');
    }
  }
}

function scheduleRebuild(trigger) {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => runBuildSafely(trigger), DEBOUNCE_MS);
}

function shouldIgnore(filename) {
  if (!filename) {
    return false;
  }

  return (
    filename.includes(`${path.sep}.`) || filename.endsWith('~') || filename.endsWith('.swp')
  );
}

process.env.NODE_ENV = process.env.NODE_ENV || 'development';

runBuildSafely('initial');

fs.watch(path.join(rootDir, 'public'), { recursive: true }, (_, filename) => {
  if (!shouldIgnore(filename)) scheduleRebuild(filename || 'public');
});
fs.watch(__dirname, (_, filename) => {
  if (!filename || buildInputs.has(filename)) scheduleRebuild(filename || 'scripts');
});

console.log(`[watch-static] watching public/ and ${[...buildInputs].join(', ')}`);
