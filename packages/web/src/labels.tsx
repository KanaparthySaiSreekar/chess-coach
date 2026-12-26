// How a move label looks (feature A17): one colour and one small symbol per label, used for the
// badge on the board, the mark in the move list and the line under the board. The label itself is
// worked out on the server from the engine's grading; nothing here decides anything. The icons
// themselves, and the two sets to choose from (D127), are drawn in label-icons.ts.

import { createContext, useContext } from 'react';
import { LABEL_NAME, LABEL_PHRASE, NOT_SURE, type Color, type Judged, type MoveLabel } from '@chess-coach/core';
import { discSvg, labelColor, type LabelIcons } from './label-icons.ts';
import { San } from './San.tsx';

export { labelColor, type LabelIcons } from './label-icons.ts';

/** The icon set chosen in the settings; the analysis board provides it. */
export const LabelIconsContext = createContext<LabelIcons>('raised');

/** A label's colour as text: on the light page it is mixed with the ink, so yellow and orange can be read. */
export const labelInk = (label: MoveLabel, icons: LabelIcons = 'raised') => `color-mix(in srgb, ${labelColor(label, icons)} var(--label-ink), var(--ink))`;

/** The same disc for use in text: the move list, the lines, the caption. */
export function Badge({ label, small }: { label: MoveLabel; small?: boolean }) {
  const icons = useContext(LabelIconsContext);
  return (
    <svg className={`badge${small ? ' small' : ''} ${icons}`} viewBox="0 0 100 100" role="img" aria-label={LABEL_NAME[label]}>
      <title>{LABEL_NAME[label]}</title>
      <g dangerouslySetInnerHTML={{ __html: discSvg(label, icons) }} />
    </svg>
  );
}

/** The line under the board for a move the engine is not sure about (B11): no label, and why. */
export function NotSure({ san, by, figurine }: { san: string; by: Color; figurine: boolean }) {
  return (
    <div className="verdict unsure">
      <span>
        <strong className="verdict-move">
          <San san={san} by={by} figurine={figurine} />
        </strong>
        : {NOT_SURE}
      </span>
    </div>
  );
}

/** The line under the board: "♘f3 is the best move", "♕h5 is a blunder: it loses a queen. ♘f3 was best." */
export function Verdict({ san, by, judged, figurine, alt, betterShown }: { san: string; by: Color; judged: Judged; figurine: boolean; alt?: boolean; betterShown?: boolean }) {
  const color = labelColor(judged.label, useContext(LabelIconsContext));
  const bad = judged.label === 'inaccuracy' || judged.label === 'mistake' || judged.label === 'miss' || judged.label === 'blunder';
  const mover: Color = by;
  return (
    <div className="verdict" style={{ borderColor: color }}>
      <Badge label={judged.label} />
      <span>
        {alt && <span className="alt-tag">Alternative</span>}
        <strong className="verdict-move">
          <San san={san} by={mover} figurine={figurine} />
        </strong>{' '}
        <span style={{ color, fontWeight: 700 }}>{LABEL_PHRASE[judged.label]}</span>
        {judged.why ? `: ${judged.why}.` : '.'}
        {judged.best && (
          <>
            {' '}
            {/* in the colour of its arrow on the board, when that is drawn */}
            <strong className={betterShown ? 'better-move' : undefined}>
              <San san={judged.best} by={mover} figurine={figurine} />
            </strong>{' '}
            {bad ? 'was best.' : "was the engine's first choice."}
          </>
        )}
      </span>
    </div>
  );
}
