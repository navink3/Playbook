/**
 * RFC 8785 JSON Canonicalization Scheme (JCS).
 *
 * - Object members are sorted by their names as arrays of UTF-16 code units (the default
 *   JavaScript string order), recursively.
 * - Strings are written as ECMAScript JSON.stringify writes them, which is what RFC 8785 section
 *   3.2.2.2 specifies. Lone surrogates are not I-JSON (RFC 7493) and are refused.
 * - Numbers are written as ECMAScript Number.prototype.toString writes them (RFC 8785 section
 *   3.2.2.3), which JSON.stringify also uses. NaN and the infinities are refused; -0 is written 0.
 * - No whitespace.
 *
 * Object members whose value is undefined are left out, as JSON.stringify does, so an optional
 * property that is absent and one that is undefined have the same identity. Anything else that is
 * not JSON (undefined in an array, functions, symbols, bigints, class instances) is refused.
 */

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export class CanonicalJsonError extends Error {
  constructor(
    message: string,
    readonly path: string,
  ) {
    super(`${message} at ${path || '/'}`);
    this.name = 'CanonicalJsonError';
  }
}

function pointer(path: string, key: string | number): string {
  return `${path}/${String(key).replace(/~/g, '~0').replace(/\//g, '~1')}`;
}

function writeString(value: string, path: string): string {
  if (LONE_SURROGATE.test(value)) throw new CanonicalJsonError('Lone surrogate in string', path);
  return JSON.stringify(value);
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function write(value: unknown, path: string): string {
  switch (typeof value) {
    case 'string':
      return writeString(value, path);
    case 'number':
      if (!Number.isFinite(value)) throw new CanonicalJsonError('Number is not finite', path);
      // JSON.stringify gives the ECMAScript Number serialisation RFC 8785 requires, and -0 as 0.
      return JSON.stringify(value);
    case 'boolean':
      return value ? 'true' : 'false';
    case 'object': {
      if (value === null) return 'null';
      if (Array.isArray(value)) {
        const parts: string[] = [];
        for (let i = 0; i < value.length; i++) {
          if (!(i in value) || value[i] === undefined)
            throw new CanonicalJsonError('Array holds a value that is not JSON', pointer(path, i));
          parts.push(write(value[i], pointer(path, i)));
        }
        return `[${parts.join(',')}]`;
      }
      if (!isPlainObject(value)) throw new CanonicalJsonError('Value is not a plain object', path);
      const keys = Object.keys(value).sort();
      const parts: string[] = [];
      for (const key of keys) {
        const member = value[key];
        if (member === undefined) continue;
        parts.push(`${writeString(key, path)}:${write(member, pointer(path, key))}`);
      }
      return `{${parts.join(',')}}`;
    }
    default:
      throw new CanonicalJsonError(`A ${typeof value} is not JSON`, path);
  }
}

/** Serialise a JSON value as RFC 8785 canonical JSON. Throws CanonicalJsonError for non-JSON. */
export function canonicalize(value: unknown): string {
  return write(value, '');
}
