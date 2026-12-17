import { describe, expect, it } from 'vitest';
import { contrastText, hsvToRgb, isValidHex, mix, parseColor, rgbToHsv, toHex, withAlpha } from '../src/core/color';

describe('cores', () => {
  it('parse de hex curto/longo/rgba', () => {
    expect(parseColor('#f00')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseColor('#00ff0080').a).toBeCloseTo(0.5, 1);
    expect(parseColor('rgba(1, 2, 3, 0.4)')).toEqual({ r: 1, g: 2, b: 3, a: 0.4 });
  });
  it('HSV ida e volta', () => {
    for (const hex of ['#1f4fd1', '#ffffff', '#000000', '#e64980', '#16935a']) {
      expect(toHex(hsvToRgb(rgbToHsv(parseColor(hex))))).toBe(hex);
    }
  });
  it('contraste', () => {
    expect(contrastText('#ffffff')).toBe('#14161c');
    expect(contrastText('#1b1f2a')).toBe('#ffffff');
  });
  it('mix e alpha', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(withAlpha('#ff0000', 0.5)).toBe('rgba(255,0,0,0.5)');
    expect(isValidHex('#abc')).toBe(true);
    expect(isValidHex('abc')).toBe(false);
  });
});
