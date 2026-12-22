import test from 'node:test';
import assert from 'node:assert/strict';
import { detectAccessBlock } from '../src/monitor.js';

test('erkennt einen Bot-/CAPTCHA-Hinweis', () => {
  assert.equal(detectAccessBlock('Please confirm you are not a robot'), true);
  assert.equal(detectAccessBlock('Flüge nach Palma'), false);
});
