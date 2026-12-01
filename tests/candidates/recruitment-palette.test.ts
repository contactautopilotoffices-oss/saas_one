import assert from 'node:assert/strict';
import { it } from 'node:test';
import { stageFill } from '../../frontend/components/recruitment/workspace/hub-ui';

const luminance = (hex: string) => {
  const [r, g, b] = hex.match(/[0-9a-f]{2}/gi)!.map(c => parseInt(c, 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

it('keeps labels readable across the full reel chart palette', () => {
  for (let i = 0; i < 7; i++) {
    const [background, text] = stageFill(i);
    const [light, dark] = [luminance(background), luminance(text)].sort((a, b) => b - a);
    assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, `${text} on ${background} needs 4.5:1 contrast`);
  }
});
