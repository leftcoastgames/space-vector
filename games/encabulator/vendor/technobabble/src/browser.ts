// src/browser.ts — browser bundle entry: exposes the whole API on window.Technobabble
import * as api from './generator';

const w = globalThis as unknown as { Technobabble?: unknown };
w.Technobabble = {
  version: api.VERSION,
  createGenerator: api.createGenerator,
};
