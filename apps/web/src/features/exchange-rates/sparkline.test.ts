import { describe, expect, it } from 'vitest'
import { MIN_SPARKLINE_POINTS, sparkline } from './sparkline'

/** Geometry only: where a point sits on a small canvas, never a figure to read. */

describe('sparkline', () => {
  it('needs at least three points to say anything', () => {
    expect(MIN_SPARKLINE_POINTS).toBe(3)
    expect(sparkline(['5.1', '5.2'], 72, 28)).toBeNull()
    expect(sparkline(['5.1', '5.2', '5.3'], 72, 28)).not.toBeNull()
  })

  it('runs oldest to newest left to right and higher rates higher up', () => {
    const line = sparkline(['5.0', '6.0', '5.5'], 72, 28, 3)!

    expect(line.points).toBe('3,25 36,3 69,14')
    expect(line.last).toEqual({ x: 69, y: 14 })
  })

  it('draws a level line through the middle when every rate is the same', () => {
    const line = sparkline(['5.4', '5.4', '5.4'], 72, 28, 3)!

    expect(line.points).toBe('3,14 36,14 69,14')
  })

  it('scales each pair on its own: the shape, not the size', () => {
    const small = sparkline(['0.0356', '0.0360', '0.0358'], 72, 28, 3)!
    const large = sparkline(['356', '360', '358'], 72, 28, 3)!

    expect(small.points).toBe(large.points)
  })

  it('gives up on anything that is not a plain decimal', () => {
    expect(sparkline(['5.1', 'abc', '5.3'], 72, 28)).toBeNull()
    expect(sparkline(['5.1', '', '5.3'], 72, 28)).toBeNull()
    expect(sparkline(['5.1', '-5.2', '5.3'], 72, 28)).toBeNull()
  })

  it('keeps every point inside the box', () => {
    const line = sparkline(['1.0', '9.0', '4.0', '7.0'], 72, 28, 3)!
    const coordinates = line.points.split(' ').map((pair) => pair.split(',').map(Number))

    for (const [x, y] of coordinates) {
      expect(x).toBeGreaterThanOrEqual(3)
      expect(x).toBeLessThanOrEqual(69)
      expect(y).toBeGreaterThanOrEqual(3)
      expect(y).toBeLessThanOrEqual(25)
    }
  })
})
