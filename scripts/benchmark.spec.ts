import { describe, expect, it } from 'vitest'
import { roundOrder, summarize } from './benchmark.ts'

describe('roundOrder', () => {
  it('gives every executable each position once per rotation', () => {
    const subjects = ['a', 'b', 'c', 'd']
    for (const first of [0, 4]) {
      const orders = Array.from({ length: 4 }, (_, index) => roundOrder(subjects, first + index))
      for (const position of subjects.keys()) {
        expect(orders.map(order => order[position]).sort()).toEqual(subjects)
      }
    }
  })

  it('runs every second rotation backwards', () => {
    expect([0, 1, 2, 3].map(round => roundOrder(['a', 'b'], round).join(''))).toEqual(['ab', 'ba', 'ba', 'ab'])
  })

  it('repeats a single executable', () => {
    expect([0, 1, 2].map(round => roundOrder(['a'], round))).toEqual([['a'], ['a'], ['a']])
  })
})

describe('summarize', () => {
  it('reports the median and quartiles of unsorted measurements', () => {
    expect(summarize([4, 1, 3, 2, 100], 1)).toBe('3.0 (2.0-4.0)')
  })
})
