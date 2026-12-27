import { sha256Hex } from './crypto.ts';
import type { GameState } from './types.ts';

function canonicalizeValue(value: unknown): string {
  if (value === null) {
    return 'null';
  }
  const valueType = typeof value;
  if (valueType === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (valueType === 'number') {
    if (!Number.isFinite(value as number)) {
      throw new Error('Cannot canonicalize non-finite number');
    }
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (valueType === 'string') {
    return JSON.stringify(value);
  }
  if (valueType !== 'object') {
    throw new Error(`Cannot canonicalize unsupported type: ${valueType}`);
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i += 1) {
      const item = value[i];
      parts.push(item === undefined ? 'null' : canonicalizeValue(item));
    }
    return `[${parts.join(',')}]`;
  }
  if (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Map ||
    value instanceof Set
  ) {
    throw new Error('Cannot canonicalize non-plain object');
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries: string[] = [];
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const propVal = record[key];
    if (propVal === undefined) {
      continue;
    }
    entries.push(`${JSON.stringify(key)}:${canonicalizeValue(propVal)}`);
  }
  return `{${entries.join(',')}}`;
}

export function canonicalizeJson(value: unknown): string {
  if (value === undefined) {
    throw new Error('Cannot canonicalize top-level undefined');
  }
  return canonicalizeValue(value);
}

export async function computeStateHash(state: GameState): Promise<string> {
  return sha256Hex(canonicalizeJson(state));
}
