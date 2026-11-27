// story: T1-01 · KPI comparisons are exact and rounded half-up
import { describe, expect, it } from 'vitest';
import { basisPointsToPercent, percentChange, pointsChange } from './metrics';

describe('percentChange', () => {
  it('computes the change against the previous period', () => {
    expect(percentChange(141_000_000n, 126_118_000n)).toEqual({
      direction: 'up',
      magnitude: '11.8',
    });
    expect(percentChange(90n, 100n)).toEqual({ direction: 'down', magnitude: '10.0' });
    expect(percentChange(100n, 100n)).toEqual({ direction: 'flat', magnitude: '0.0' });
  });

  it('rounds half-up and stays exact for very large amounts', () => {
    expect(percentChange(1_000_500n, 1_000_000n, 2)).toEqual({
      direction: 'up',
      magnitude: '0.05',
    });
    expect(percentChange(9_007_199_254_740_993_00n, 9_007_199_254_740_992_00n, 1)).toEqual({
      direction: 'flat',
      magnitude: '0.0',
    });
  });

  it('has no percentage when the previous value is zero', () => {
    expect(percentChange(500n, 0n)).toBeNull();
  });
});

describe('pointsChange and basisPointsToPercent', () => {
  it('reports rate changes in percentage points', () => {
    expect(pointsChange(9860, 9820)).toEqual({ direction: 'up', magnitude: '0.4' });
    expect(pointsChange(9810, 9860)).toEqual({ direction: 'down', magnitude: '0.5' });
  });

  it('formats basis points as a percentage', () => {
    expect(basisPointsToPercent(9860)).toBe('98.6');
    expect(basisPointsToPercent(10000)).toBe('100.0');
    expect(() => basisPointsToPercent(98.6)).toThrow(RangeError);
  });
});
