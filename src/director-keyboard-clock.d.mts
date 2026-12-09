export type Anchor = { keyboardUs: number; sourceUs: number };

export function keyboardClock(points: {
  first: Anchor;
  last?: Anchor;
  intermediate?: Anchor[];
}): { rate: number; at: (us: number) => number };
