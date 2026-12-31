'use strict';

function validCounterId(value) {
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
}

module.exports = { validCounterId };
