// src/index.ts — library entry point
export * from './rng';
export {
  VERSION,
  createGenerator,
  type GenerateOptions,
  type BabbleResult,
  type Datasheet,
  type GeneratorStats,
  type Generator,
} from './generator';
export {
  MarkovEngine,
  GrammarEngine,
  buildHarvest,
  morph,
  pluralize,
  type GrammarOptions,
  type Harvest,
} from './engines';
export { polish, lint, anFor, type PolishResult } from './polish';
