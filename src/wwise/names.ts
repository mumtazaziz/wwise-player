const FNV32 = { offset: 2166136261n, prime: 16777619n, bits: 32 };
const FNV64 = { offset: 14695981039346656037n, prime: 1099511628211n, bits: 64 };

function hash(name: string, { offset, prime, bits }: typeof FNV32): string {
  let value = offset;
  for (const byte of new TextEncoder().encode(name.toLowerCase()))
    value = BigInt.asUintN(bits, value * prime) ^ BigInt(byte);
  return String(value);
}

/**
 * The IDs that a name can have: FNV-1 hashes of the name in lower case. Banks have the short one.
 * External sources have the long one, of a file name with its extension.
 */
export function getIds(name: string): readonly string[] {
  return [hash(name, FNV32), hash(name, FNV64)];
}
