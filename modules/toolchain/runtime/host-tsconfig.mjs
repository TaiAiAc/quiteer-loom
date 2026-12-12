import fs from 'node:fs';
import path from 'node:path';

/**
 * 安全剥离 JSONC 中的 // 单行注释、/* 多行注释 * / 以及尾随逗号，
 * 同时保留字符串字面量内部的 // 与 /*（例如 URL 或 glob）。
 */
export function stripJsonCommentsAndTrailingCommas(input) {
  let out = '';
  let i = 0;
  let inString = false;
  let escaped = false;
  let comma = -1;

  while (i < input.length) {
    const ch = input[i];
    const next = input[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      comma = -1;
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    // 单行注释
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < input.length && input[i] !== '\n' && input[i] !== '\r') {
        i += 1;
      }
      continue;
    }

    // 多行注释
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < input.length && !(input[i] === '*' && input[i + 1] === '/')) {
        i += 1;
      }
      if (i >= input.length) throw new SyntaxError('Unterminated JSONC comment');
      i += 2;
      out += ' ';
      continue;
    }

    // Only whitespace and comments may separate a trailing comma from its closer.
    if (!/\s/.test(ch)) {
      if (comma >= 0 && (ch === ']' || ch === '}')) out = out.slice(0, comma);
      comma = ch === ',' ? out.length : -1;
    }
    out += ch;
    i += 1;
  }
  return out;
}

export function parseJsonc(content) {
  const cleaned = stripJsonCommentsAndTrailingCommas(content);
  return JSON.parse(cleaned);
}

/**
 * 探测宿主项目的入口 tsconfig
 */
export function detectHostTsconfig(projectRoot, explicitName) {
  const candidates = explicitName
    ? [explicitName]
    : ['tsconfig.app.json', 'tsconfig.web.json', 'tsconfig.json'];

  for (const name of candidates) {
    const full = path.join(projectRoot, name);
    if (fs.existsSync(full)) {
      return full;
    }
  }
  return null;
}
