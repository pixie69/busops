import type { ReactNode } from 'react';

export type LayoutSeat = { id: string; deck: 'lower' | 'upper'; row: number; col: number; type: string; ladies?: boolean };
export type Toilet = { kind: 'toilet'; deck: LayoutSeat['deck']; row: number; col: number; w: number };
export type Exit = { kind: 'exit'; deck: LayoutSeat['deck']; row: number; side: 'left' | 'right' | 'aisle' | 'back'; col?: number };
export type Fixture = Toilet | Exit;

export const rowSpan = (s: Pick<LayoutSeat, 'type'>) => (s.type === 'sleeper' ? 2 : 1);
export const deckGrid = (rows: number, cols: number, back = false) => ({ gridTemplateColumns: `repeat(${rows}, var(--seat-w))${back ? ' var(--wall)' : ''}`, gridTemplateRows: `var(--wall) repeat(${cols}, var(--seat-h)) var(--wall)` });
export const cellPlace = (row: number, col: number, cols: number, span = 1) => ({ gridColumn: `${row + 1} / span ${span}`, gridRow: cols - col + 1 });
export const seatPlace = (s: Pick<LayoutSeat, 'row' | 'col' | 'type'>, cols: number) => cellPlace(s.row, s.col, cols, rowSpan(s));
export const wallPlace = (row: number, side: 'left' | 'right', cols: number) => ({ gridColumn: row + 1, gridRow: side === 'left' ? cols + 2 : 1 });
export const toiletPlace = (f: Toilet, cols: number) => ({ gridColumn: `${f.row + 1} / span 2`, gridRow: `${cols - f.col - f.w + 2} / span ${f.w}` });
export const exitPlace = (f: Exit, cols: number, rows: number) =>
  f.side === 'left' || f.side === 'right' ? wallPlace(f.row, f.side, cols) : cellPlace(f.side === 'back' ? rows : f.row, f.col ?? 0, cols);
export const exitWhere = (f: Exit) => (f.side === 'aisle' ? 'in the walkway' : f.side === 'back' ? 'on the back wall' : `${f.side} side`);
const atBack = (f: Fixture) => f.kind === 'exit' && f.side === 'back';

export const ToiletIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M6 3h4v7H6zM5 10h14a6 6 0 0 1-6 6h-2a6 6 0 0 1-6-6zM9 16l-1 5h8l-1-5" />
  </svg>
);

export const DeckTitle = ({ deck }: { deck: LayoutSeat['deck'] }) => (
  <h3>{deck === 'lower' ? 'Lower deck' : 'Upper deck'}<span className="muted"> · front on the left</span></h3>
);

type SeatView = { className: string; label: string; disabled?: boolean; pressed?: boolean; sub?: ReactNode; onClick?: () => void };

export function SeatDecks<T extends LayoutSeat>({ seats, fixtures = [], view }: { seats: T[]; fixtures?: Fixture[]; view: (seat: T) => SeatView }) {
  return (
    <div className="decks">
      {(['upper', 'lower'] as const).map(deck => {
        const list = seats.filter(s => s.deck === deck);
        if (!list.length) return null;
        const own = fixtures.filter(f => f.deck === deck);
        const cols = Math.max(...list.map(s => s.col + 1), ...own.map(f => (f.kind === 'toilet' ? f.col + f.w : 0)));
        const rows = Math.max(...list.map(s => s.row + rowSpan(s)), ...own.filter(f => !atBack(f)).map(f => f.row + (f.kind === 'toilet' ? 2 : 1)));
        return (
          <div key={deck} className="deck">
            <DeckTitle deck={deck} />
            <div className="seat-grid" style={deckGrid(rows, cols, own.some(atBack))}>
              {list.map(s => {
                const v = view(s);
                return (
                  <button
                    key={s.id}
                    type="button"
                    className={`seat ${s.type} ${s.ladies ? 'ladies' : ''} ${v.className}`}
                    style={seatPlace(s, cols)}
                    disabled={v.disabled}
                    aria-pressed={v.pressed}
                    aria-label={v.label}
                    onClick={v.onClick}
                  >
                    <b>{s.id}</b>
                    {v.sub}
                  </button>
                );
              })}
              {own.map((f, i) =>
                f.kind === 'toilet' ? (
                  <div key={i} className="toilet" style={toiletPlace(f, cols)} role="img" aria-label="Toilet"><ToiletIcon /><span>Toilet</span></div>
                ) : (
                  <div key={i} className={`exit-tag ${f.side}`} style={exitPlace(f, cols, rows)} role="img" aria-label={`Emergency exit ${exitWhere(f)}`}><span>Exit</span></div>
                ),
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
