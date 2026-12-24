import { expect, it } from 'vitest'
import { safeNext } from './safeNext'

it.each(['/saved', '/n/Kestrel?as=saas&deep=1', '/auth/reset'])('keeps %s', (path) => {
  expect(safeNext(path)).toBe(path)
})

it.each(['//evil.com', '/\\evil.com', '/\t/evil.com', '/.//evil.com', 'https://evil.com', 'javascript:alert(1)', '', null, undefined])(
  'refuses %s',
  (value) => expect(safeNext(value)).toBe('/history'),
)
