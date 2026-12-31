"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __exportStar = (this && this.__exportStar) || function(m, exports) {
    for (var p in m) if (p !== "default" && !Object.prototype.hasOwnProperty.call(exports, p)) __createBinding(exports, m, p);
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.anFor = exports.lint = exports.polish = exports.pluralize = exports.morph = exports.buildHarvest = exports.GrammarEngine = exports.MarkovEngine = exports.createGenerator = exports.VERSION = void 0;
// src/index.ts — library entry point
__exportStar(require("./rng"), exports);
var generator_1 = require("./generator");
Object.defineProperty(exports, "VERSION", { enumerable: true, get: function () { return generator_1.VERSION; } });
Object.defineProperty(exports, "createGenerator", { enumerable: true, get: function () { return generator_1.createGenerator; } });
var engines_1 = require("./engines");
Object.defineProperty(exports, "MarkovEngine", { enumerable: true, get: function () { return engines_1.MarkovEngine; } });
Object.defineProperty(exports, "GrammarEngine", { enumerable: true, get: function () { return engines_1.GrammarEngine; } });
Object.defineProperty(exports, "buildHarvest", { enumerable: true, get: function () { return engines_1.buildHarvest; } });
Object.defineProperty(exports, "morph", { enumerable: true, get: function () { return engines_1.morph; } });
Object.defineProperty(exports, "pluralize", { enumerable: true, get: function () { return engines_1.pluralize; } });
var polish_1 = require("./polish");
Object.defineProperty(exports, "polish", { enumerable: true, get: function () { return polish_1.polish; } });
Object.defineProperty(exports, "lint", { enumerable: true, get: function () { return polish_1.lint; } });
Object.defineProperty(exports, "anFor", { enumerable: true, get: function () { return polish_1.anFor; } });
