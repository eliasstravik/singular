export const PORTABLE = {
  ms: 3000,
  children: 4,
  pending: 4,
  calls: 8,
  message: 96 * 1024,
  source: 32 * 1024,
  value: 16 * 1024,
  heap: 8 * 1024 * 1024,
  stack: 256 * 1024,
  addressSpace: 2 * 1024 ** 3,
  rss: 128 * 1024 ** 2,
} as const
