// The move labels' icons (A17, D127): both sets draw every label, the raised one without a typeface.

import { describe, expect, it } from 'vitest';
import { LABEL_NAME, type MoveLabel } from '@chess-coach/core';
import { badgeSvg, discSvg, labelColor } from '../src/label-icons.ts';

const LABELS = Object.keys(LABEL_NAME) as MoveLabel[];
const faces = (svg: string) => [...svg.matchAll(/<circle class="label-face"[^>]*fill="(#[0-9a-f]{6})"/g)].map((m) => m[1]);

describe('the move label icons', () => {
  it('draw every label in both sets, one face in the label colour each', () => {
    expect(LABELS.length).toBe(11);
    for (const icons of ['raised', 'flat'] as const)
      for (const label of LABELS) {
        expect(labelColor(label, icons)).toMatch(/^#[0-9a-f]{6}$/);
        expect(faces(discSvg(label, icons))).toEqual([labelColor(label, icons)]);
        expect(faces(badgeSvg(label, icons))).toEqual([labelColor(label, icons)]);
      }
  });

  it('give each label its own colour, apart from the two greens of best and excellent', () => {
    const colours = LABELS.map((l) => labelColor(l));
    expect(new Set(colours).size).toBe(colours.length);
    expect(labelColor('best')).not.toBe(labelColor('excellent'));
  });

  it('draw the raised marks as shapes, so they look the same in every browser and in the video', () => {
    for (const label of LABELS) expect(discSvg(label, 'raised', true)).not.toContain('<text');
    // the raised disc has a darker rim under its face, and a shadow on the board only
    const onBoard = badgeSvg('blunder');
    expect(onBoard).toContain('rgba(0,0,0,0.32)');
    expect(discSvg('blunder')).not.toContain('rgba(0,0,0,0.32)');
    expect(discSvg('blunder')).toContain('fill="#8d2422"');
  });

  it('keep the first design as the flat set', () => {
    expect(labelColor('blunder', 'flat')).toBe('#d33b34');
    expect(discSvg('mistake', 'flat')).toContain('>?</text>');
  });
});
