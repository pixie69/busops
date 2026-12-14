import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { DndContext, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { DeckTitle, ToiletIcon, cellPlace, deckGrid, exitPlace, exitWhere, rowSpan, seatPlace, toiletPlace, wallPlace, type Exit, type Fixture, type LayoutSeat } from '../SeatDecks';

type Deck = LayoutSeat['deck'];
type Side = 'left' | 'right';

const sides = {
  'sleeper-1': { label: 'Single sleeper', w: 1, type: 'sleeper' },
  'seater-1': { label: 'Single seater', w: 1, type: 'seater' },
  'semi-1': { label: 'Single semi-sleeper', w: 1, type: 'semi_sleeper' },
  'sleeper-2': { label: 'Double sleeper', w: 2, type: 'sleeper' },
  'seater-2': { label: '2x2 seater', w: 2, type: 'seater' },
  'semi-2': { label: 'Double semi-sleeper', w: 2, type: 'semi_sleeper' },
} as const;
type SideKey = keyof typeof sides;
type DeckPlan = { rows: number; left: SideKey; right: SideKey };
export type Draft = { seats: LayoutSeat[]; fixtures: Fixture[]; decks: { lower: DeckPlan; upper?: DeckPlan } };

const items = [
  { key: 'seater', label: 'Seater' },
  { key: 'semi_sleeper', label: 'Semi-sleeper' },
  { key: 'sleeper', label: 'Sleeper' },
  { key: 'toilet', label: 'Toilet' },
  { key: 'exit', label: 'Emergency exit' },
] as const;
type Item = (typeof items)[number]['key'];
type Thing = LayoutSeat | Fixture;
type Target = { deck: Deck; row: number; col?: number; side?: Side | 'back' };
type Selection = { seat: string } | { fixture: number } | null;

const maxRows = 30;
const upperDefault: DeckPlan = { rows: 12, left: 'sleeper-1', right: 'sleeper-2' };
const aisleOf = (plan: DeckPlan) => sides[plan.left].w;
const colsOf = (plan: DeckPlan) => sides[plan.left].w + 1 + sides[plan.right].w;
const itemLabel = (item: Item) => items.find(i => i.key === item)!.label;

function renumber(d: Draft): Draft {
  const prefix = (deck: Deck) => (d.decks.upper ? (deck === 'lower' ? 'L' : 'U') : '');
  const seats = (['lower', 'upper'] as const).flatMap(deck =>
    d.seats.filter(s => s.deck === deck).sort((a, b) => a.row - b.row || a.col - b.col).map((s, i) => ({ ...s, id: `${prefix(deck)}${i + 1}` })),
  );
  return { ...d, seats };
}

function fillDeck(deck: Deck, plan: DeckPlan): LayoutSeat[] {
  const side = (key: SideKey, first: number) => {
    const { w, type } = sides[key];
    const step = rowSpan({ type });
    return Array.from({ length: w * Math.floor(plan.rows / step) }, (_, i): LayoutSeat => ({ id: '', deck, row: Math.floor(i / w) * step, col: first + (i % w), type }));
  };
  return [...side(plan.left, 0), ...side(plan.right, aisleOf(plan) + 1)];
}

function planDeck(d: Draft, deck: Deck, plan: DeckPlan | undefined): Draft {
  return renumber({
    decks: { ...d.decks, [deck]: plan },
    seats: [...d.seats.filter(s => s.deck !== deck), ...(plan ? fillDeck(deck, plan) : [])],
    fixtures: d.fixtures.filter(f => f.deck !== deck),
  });
}

export const typeNames: Record<string, string> = { seater: 'Seater', semi_sleeper: 'Semi-sleeper', sleeper: 'Sleeper' };

export function summary(d: Draft) {
  const counts = Object.entries(typeNames).map(([type, name]) => [d.seats.filter(s => s.type === type).length, name] as const).filter(([n]) => n);
  const toilets = d.fixtures.filter(f => f.kind === 'toilet').length;
  const exits = d.fixtures.length - toilets;
  return [
    `${d.seats.length} seats${counts.length > 1 ? ` (${counts.map(([n, name]) => `${n} ${name.toLowerCase()}`).join(', ')})` : ''}`,
    toilets && `${toilets} toilet${toilets > 1 ? 's' : ''}`,
    exits && `${exits} exit${exits > 1 ? 's' : ''}`,
  ].filter(Boolean).join(' · ');
}

export function draftFromBus(seats: LayoutSeat[], fixtures: Fixture[]): Draft {
  const plan = (deck: Deck): DeckPlan | undefined => {
    const own = seats.filter(s => s.deck === deck);
    if (!own.length) return undefined;
    const cols = Math.max(...own.map(s => s.col)) + 1;
    const used = new Set(own.map(s => s.col));
    const aisle = Array.from({ length: cols }, (_, c) => c).find(c => !used.has(c)) ?? Math.min(2, cols);
    const pick = (onSide: LayoutSeat[], w: number): SideKey => {
      const count = (t: string) => onSide.filter(s => s.type === t).length;
      const type = ['sleeper', 'semi_sleeper', 'seater'].reduce((a, b) => (count(b) > count(a) ? b : a), 'seater');
      const width = Math.min(2, Math.max(1, w));
      return (Object.keys(sides) as SideKey[]).find(k => sides[k].type === type && sides[k].w === width) ?? (width === 1 ? 'seater-1' : 'seater-2');
    };
    const rows = Math.max(...own.map(s => s.row + rowSpan(s)), ...fixtures.filter(f => f.deck === deck && f.kind === 'toilet').map(f => f.row + 2));
    return { rows: Math.min(rows, maxRows), left: pick(own.filter(s => s.col < aisle), aisle), right: pick(own.filter(s => s.col > aisle), cols - aisle - 1) };
  };
  return { seats, fixtures, decks: { lower: plan('lower') ?? { rows: 12, left: 'sleeper-1', right: 'seater-2' }, upper: plan('upper') } };
}

export function startDraft(): Draft {
  const lower: DeckPlan = { rows: 12, left: 'sleeper-1', right: 'seater-2' };
  return renumber({ decks: { lower, upper: upperDefault }, fixtures: [], seats: [...fillDeck('lower', lower), ...fillDeck('upper', upperDefault)] });
}

function drop(d: Draft, item: Item, t: Target, moving?: Thing): Draft | string {
  const plan = d.decks[t.deck]!;
  const aisle = aisleOf(plan);
  const side = t.col === undefined ? null : t.col < aisle ? 'left' : t.col > aisle ? 'right' : null;
  const seats = d.seats.filter(s => s !== moving);
  const fixtures = d.fixtures.filter(f => f !== moving);

  if (item === 'exit') {
    const at = t.side ?? side ?? 'aisle';
    const exit: Exit = at === 'left' || at === 'right' ? { kind: 'exit', deck: t.deck, row: t.row, side: at } : { kind: 'exit', deck: t.deck, row: at === 'back' ? 0 : t.row, side: at, col: t.col };
    const same = (f: Fixture) => f.kind === 'exit' && f.deck === exit.deck && f.side === exit.side && f.row === exit.row && f.col === exit.col;
    return { ...d, seats, fixtures: [...fixtures.filter(f => !same(f)), exit] };
  }
  if (t.side || !side) return t.side ? 'Only emergency exits go on the wall.' : 'That is the aisle. Only an emergency exit goes there.';

  const area =
    item === 'toilet'
      ? { row: Math.min(t.row, plan.rows - 2), col: side === 'left' ? 0 : aisle + 1, w: sides[plan[side]].w, h: 2 }
      : { row: t.row, col: t.col!, w: 1, h: rowSpan({ type: item }) };
  if (area.row < 0 || area.row + area.h > plan.rows) return `A ${itemLabel(item).toLowerCase()} needs two rows. Make the deck longer or drop it closer to the front.`;

  const hits = (row: number, col: number, w: number, h: number) => row < area.row + area.h && area.row < row + h && col < area.col + area.w && area.col < col + w;
  const keptSeats = seats.filter(s => s.deck !== t.deck || !hits(s.row, s.col, 1, rowSpan(s)));
  const keptFixtures = fixtures.filter(f => f.kind !== 'toilet' || f.deck !== t.deck || !hits(f.row, f.col, f.w, 2));
  if (item === 'toilet') return renumber({ ...d, seats: keptSeats, fixtures: [...keptFixtures, { kind: 'toilet', deck: t.deck, row: area.row, col: area.col, w: area.w }] });
  const ladies = moving && 'id' in moving ? moving.ladies : undefined;
  return renumber({ ...d, fixtures: keptFixtures, seats: [...keptSeats, { id: '', deck: t.deck, row: area.row, col: area.col, type: item, ...(ladies ? { ladies } : {}) }] });
}

const remove = (d: Draft, thing: Thing): Draft => renumber({ ...d, seats: d.seats.filter(s => s !== thing), fixtures: d.fixtures.filter(f => f !== thing) });

type PieceProps = { id: string; data: { item: Item; thing?: Thing }; dropAt?: Target; className: string; style?: CSSProperties; label: string; pressed?: boolean; onClick: () => void; children: ReactNode };

function Piece({ id, data, dropAt, className, style, label, pressed, onClick, children }: PieceProps) {
  const drag = useDraggable({ id, data });
  const target = useDroppable({ id: `on:${id}`, data: dropAt, disabled: !dropAt });
  const t = drag.transform;
  return (
    <button
      ref={node => (drag.setNodeRef(node), target.setNodeRef(node))}
      type="button"
      className={`${className} ${drag.isDragging ? 'dragging' : ''} ${target.isOver ? 'over' : ''}`}
      style={{ ...style, transform: t ? `translate3d(${t.x}px, ${t.y}px, 0)` : undefined }}
      {...drag.attributes}
      {...drag.listeners}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function Spot({ id, data, className, style, label, tabbable, onClick, children }: { id: string; data: Target | { bin: true }; className: string; style?: CSSProperties; label: string; tabbable: boolean; onClick?: () => void; children?: ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id, data });
  return (
    <button ref={setNodeRef} type="button" className={`${className} ${isOver ? 'over' : ''}`} style={style} aria-label={label} tabIndex={tabbable ? 0 : -1} onClick={onClick}>
      {children}
    </button>
  );
}

export function LayoutEditor({ draft, onChange }: { draft: Draft; onChange: (d: Draft) => void }) {
  const [armed, setArmed] = useState<Item | null>(null);
  const [selected, setSelected] = useState<Selection>(null);
  const [hint, setHint] = useState('');
  const [undo, setUndo] = useState<{ draft: Draft; note: string } | null>(null);
  const lastDrag = useRef(0);
  const click = (fn: () => void) => () => {
    if (Date.now() - lastDrag.current > 300) fn();
  };
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }));

  function commit(next: Draft, note = '') {
    setUndo({ draft, note });
    onChange(next);
  }

  function apply(result: Draft | string, note = '') {
    if (typeof result === 'string') return setHint(result);
    setHint('');
    setUndo({ draft, note });
    setSelected(null);
    onChange(result);
  }

  function onDragEnd({ active, over }: DragEndEvent) {
    lastDrag.current = Date.now();
    const from = active.data.current as PieceProps['data'] | undefined;
    const to = over?.data.current as Target | { bin: true } | undefined;
    if (!to || !from || !items.some(i => i.key === from.item)) return;
    if ('bin' in to) return from.thing && apply(remove(draft, from.thing));
    apply(drop(draft, from.item, to, from.thing));
  }

  function tapSpace(t: Target) {
    if (armed) apply(drop(draft, armed, t));
    else setHint('Pick an item from the tray first, or drag one onto the bus.');
  }

  const refilled = (deck: Deck) => `${deck === 'lower' ? 'Lower' : 'Upper'} deck refilled, so changes you made on it were cleared. Press Undo to get them back.`;

  function setLength(deck: Deck, input: HTMLInputElement) {
    const plan = draft.decks[deck]!;
    const rows = Math.min(maxRows, Math.max(2, Math.round(Number(input.value)) || plan.rows));
    input.value = String(rows);
    if (rows !== plan.rows) apply(planDeck(draft, deck, { ...plan, rows }), refilled(deck));
  }

  const seat = selected && 'seat' in selected ? draft.seats.find(s => s.id === selected.seat) : undefined;
  const fixture = selected && 'fixture' in selected ? draft.fixtures[selected.fixture] : undefined;

  function rename(input: HTMLInputElement) {
    if (!seat) return;
    const id = input.value.trim().toUpperCase();
    const error = !id ? 'Enter a seat name' : id !== seat.id && draft.seats.some(s => s.id === id) ? `${id} is already used` : '';
    input.setCustomValidity(error);
    if (error) return input.reportValidity();
    if (id !== seat.id) commit({ ...draft, seats: draft.seats.map(s => (s === seat ? { ...s, id } : s)) });
    setSelected({ seat: id });
  }

  function onNameKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter') e.preventDefault(), rename(e.currentTarget);
  }

  return (
    <DndContext sensors={sensors} onDragStart={() => (lastDrag.current = Date.now())} onDragEnd={onDragEnd} onDragCancel={() => (lastDrag.current = Date.now())}>
      <div className="layout-editor">
        <section className="layout-step">
          <h4><span className="step-no">1</span>Seats on each side</h4>
          <p className="muted">Pick what fills each side of the bus. Changing a side or the length refills that deck.</p>
          <div className="tabs deck-count" role="group" aria-label="Number of decks">
            {([false, true] as const).map(two => (
              <button key={String(two)} type="button" aria-pressed={!!draft.decks.upper === two}
                onClick={() => !!draft.decks.upper !== two && apply(planDeck(draft, 'upper', two ? upperDefault : undefined), two ? '' : 'Upper deck removed. Press Undo to bring it back.')}>
                {two ? 'Double deck' : 'Single deck'}
              </button>
            ))}
          </div>
          <div className="deck-plans">
            {(['lower', 'upper'] as const).map(deck => {
              const plan = draft.decks[deck];
              if (!plan) return null;
              return (
                <fieldset key={deck} className="deck-plan">
                  <legend>{!draft.decks.upper ? 'Seats' : deck === 'lower' ? 'Lower deck' : 'Upper deck'}</legend>
                  {(['left', 'right'] as const).map(side => (
                    <label key={side}>{side === 'left' ? 'Left side' : 'Right side'}
                      <select value={plan[side]} onChange={e => apply(planDeck(draft, deck, { ...plan, [side]: e.target.value as SideKey }), refilled(deck))}>
                        {Object.entries(sides).map(([key, s]) => <option key={key} value={key}>{s.label}</option>)}
                      </select>
                    </label>
                  ))}
                  <div className="stepper" role="group" aria-label={`Length of the ${deck} deck`}>
                    <span>Length</span>
                    <button type="button" aria-label="Make the deck shorter" disabled={plan.rows <= 2} onClick={() => apply(planDeck(draft, deck, { ...plan, rows: plan.rows - 1 }), refilled(deck))}>−</button>
                    <input key={plan.rows} type="number" min={2} max={maxRows} defaultValue={plan.rows} aria-label={`Length of the ${deck} deck, in seat rows`}
                      onBlur={e => setLength(deck, e.currentTarget)} onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), setLength(deck, e.currentTarget))} />
                    <button type="button" aria-label="Make the deck longer" disabled={plan.rows >= maxRows} onClick={() => apply(planDeck(draft, deck, { ...plan, rows: plan.rows + 1 }), refilled(deck))}>+</button>
                    <span className="muted">seat rows</span>
                  </div>
                </fieldset>
              );
            })}
          </div>
        </section>

        <section className="layout-step">
          <h4><span className="step-no">2</span>Adjust the layout</h4>
          <p className="muted">Drag an item onto the bus, or tap it and then tap a space. Dropping on a seat replaces it. Tap a seat to rename it or keep it for ladies.</p>
          <div className="tray" role="group" aria-label="Items to add">
            {items.map(i => (
              <Piece key={i.key} id={`new:${i.key}`} data={{ item: i.key }} className={`tray-item item-${i.key}`} label={`${i.label}. Drag onto the bus, or press and then tap a space`}
                pressed={armed === i.key} onClick={click(() => (setArmed(a => (a === i.key ? null : i.key)), setHint('')))}>
                <span className="tray-shape" aria-hidden="true">{i.key === 'toilet' && <ToiletIcon />}</span>
                {i.label}
              </Piece>
            ))}
            <button type="button" className="undo" disabled={!undo} onClick={() => undo && (onChange(undo.draft), setUndo(null), setSelected(null), setHint(''))}>Undo</button>
            <Spot id="bin" data={{ bin: true }} className="bin" label="Bin. Drag an item here to remove it" tabbable={false}>Drop here to remove</Spot>
          </div>
          <a className="skip-link" href="#add-bus">Skip to Add bus</a>
          {undo?.note && <p className="layout-hint" role="status">{undo.note}</p>}
          {armed && <p className="layout-hint" role="status">Tap a space on the bus to place: {itemLabel(armed)}. Tap {itemLabel(armed)} again to stop.</p>}
          {hint && <p className="layout-hint warn" role="status">{hint}</p>}

        <div className="decks">
          {(['upper', 'lower'] as const).map(deck => {
            const plan = draft.decks[deck];
            if (!plan) return null;
            const cols = colsOf(plan);
            const aisle = aisleOf(plan);
            const seats = draft.seats.filter(s => s.deck === deck);
            const fixtures = draft.fixtures.map((f, index) => ({ f, index })).filter(x => x.f.deck === deck);
            const covered = (row: number, col: number) =>
              seats.some(s => s.col === col && row >= s.row && row < s.row + rowSpan(s)) ||
              fixtures.some(({ f }) => f.kind === 'toilet' && col >= f.col && col < f.col + f.w && row >= f.row && row < f.row + 2);
            const rows = Array.from({ length: plan.rows }, (_, row) => row);
            return (
              <div key={deck} className="deck">
                <DeckTitle deck={deck} />
                <div className="seat-grid editing" style={deckGrid(plan.rows, cols, true)}>
                  {rows.flatMap(row =>
                    (['left', 'right'] as const).map(side => (
                      <Spot key={`w${row}${side}`} id={`wall:${deck}:${row}:${side}`} data={{ deck, row, side }} className="wall-cell"
                        style={wallPlace(row, side, cols)} label={`${side} wall, row ${row + 1}`}
                        tabbable={armed === 'exit'} onClick={() => tapSpace({ deck, row, side })} />
                    )),
                  )}
                  {Array.from({ length: cols }, (_, col) => (
                    <Spot key={`b${col}`} id={`back:${deck}:${col}`} data={{ deck, row: plan.rows, col, side: 'back' }} className="wall-cell back"
                      style={cellPlace(plan.rows, col, cols)} label={`Back wall, ${col < aisle ? 'left' : col > aisle ? 'right' : 'middle'}`}
                      tabbable={armed === 'exit'} onClick={() => tapSpace({ deck, row: plan.rows, col, side: 'back' })} />
                  ))}
                  {rows.map(row => (
                    <Spot key={`a${row}`} id={`aisle:${deck}:${row}`} data={{ deck, row, col: aisle }} className="cell-aisle"
                      style={cellPlace(row, aisle, cols)} label={`Walkway, row ${row + 1}`}
                      tabbable={armed === 'exit'} onClick={() => tapSpace({ deck, row, col: aisle })} />
                  ))}
                  {rows.flatMap(row =>
                    Array.from({ length: cols }, (_, col) =>
                      col === aisle || covered(row, col) ? null : (
                        <Spot key={`c${row}:${col}`} id={`cell:${deck}:${row}:${col}`} data={{ deck, row, col }} className="cell-empty"
                          style={cellPlace(row, col, cols)} label={`Empty space, row ${row + 1}, ${col < aisle ? 'left' : 'right'} side`}
                          tabbable onClick={() => tapSpace({ deck, row, col })} />
                      ),
                    ),
                  )}
                  {seats.map(s => (
                    <Piece key={s.id} id={`seat:${s.id}`} data={{ item: s.type as Item, thing: s }} dropAt={{ deck, row: s.row, col: s.col }}
                      className={`seat available ${s.type} ${s.ladies ? 'ladies' : ''} ${seat === s ? 'inspect' : ''}`}
                      style={seatPlace(s, cols)}
                      label={`Seat ${s.id}, ${s.type.replace('_', '-')}${s.ladies ? ', ladies' : ''}`}
                      onClick={click(() => (armed ? tapSpace({ deck, row: s.row, col: s.col }) : setSelected({ seat: s.id })))}>
                      <b>{s.id}</b>
                      <small>{s.type === 'semi_sleeper' ? 'Semi' : typeNames[s.type]}</small>
                    </Piece>
                  ))}
                  {fixtures.map(({ f, index }) =>
                    f.kind === 'toilet' ? (
                      <Piece key={`f${index}`} id={`fixture:${index}`} data={{ item: 'toilet', thing: f }} dropAt={{ deck, row: f.row, col: f.col }}
                        className={`toilet ${fixture === f ? 'inspect' : ''}`} style={toiletPlace(f, cols)} label="Toilet" onClick={click(() => setSelected({ fixture: index }))}>
                        <ToiletIcon /><span>Toilet</span>
                      </Piece>
                    ) : (
                      <Piece key={`f${index}`} id={`fixture:${index}`} data={{ item: 'exit', thing: f }}
                        className={`exit-tag ${f.side} ${fixture === f ? 'inspect' : ''}`} style={exitPlace(f, cols, plan.rows)} label={`Emergency exit ${exitWhere(f)}${f.side === 'back' ? '' : `, row ${f.row + 1}`}`}
                        onClick={click(() => setSelected({ fixture: index }))}>
                        <span>Exit</span>
                      </Piece>
                    ),
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <ul className="legend layout-legend" aria-label="Key">
          <li><i className="seat-key" />Seater or semi-sleeper</li>
          <li><i className="seat-key tall" />Sleeper</li>
          <li><i className="ladies" />Ladies</li>
          <li><i className="toilet-key" />Toilet</li>
          <li><i className="exit-key" />Emergency exit</li>
        </ul>

        {(seat || fixture) && (
          <div className="layout-selected" role="group" aria-label="Selected item">
            {seat ? (
              <>
                <strong>Seat {seat.id}</strong>
                <span className="muted">{typeNames[seat.type]}</span>
                <label>Name<input key={seat.id} defaultValue={seat.id} maxLength={8} onKeyDown={onNameKey} onBlur={e => rename(e.currentTarget)} onInput={e => e.currentTarget.setCustomValidity('')} /></label>
                <label className="check">
                  <input type="checkbox" checked={!!seat.ladies} onChange={e => commit({ ...draft, seats: draft.seats.map(s => (s === seat ? { ...s, ladies: e.target.checked } : s)) })} />
                  Keep for ladies
                </label>
              </>
            ) : (
              <strong>{fixture!.kind === 'toilet' ? 'Toilet' : `Emergency exit ${exitWhere(fixture as Exit)}`}</strong>
            )}
            <button type="button" onClick={() => apply(remove(draft, (seat ?? fixture)!))}>Remove</button>
            <button type="button" className="link" onClick={() => setSelected(null)}>Done</button>
            {seat && <p className="muted">Moving or adding seats numbers them again, so rename seats last.</p>}
          </div>
        )}
        </section>
      </div>
    </DndContext>
  );
}
