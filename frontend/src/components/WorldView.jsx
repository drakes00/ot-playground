import './WorldView.css';

// Rendering-scale constants, kept in sync with backend/src/registers.js's
// WORLD block by hand. ARCHITECTURE.md §5.2 treats these as arbitrary
// simulation units the frontend is free to scale however it likes, so
// this file — not a shared import — is the intended source of truth for
// "how many pixels per unit", not for the simulation itself (the backend
// remains authoritative for all process state, CLAUDE.md constraint #5).
const CONVEYOR_LENGTH = 100;
const STATION_POSITION = 50;
const BOTTLE_CAPACITY = 100;

const VIEW_WIDTH = 520;
const VIEW_HEIGHT = 220;
const CONVEYOR_X = 20;
const CONVEYOR_WIDTH = 480;
const CONVEYOR_Y = 160;
const PX_PER_UNIT = CONVEYOR_WIDTH / CONVEYOR_LENGTH;
const BOTTLE_WIDTH = 22;
const BOTTLE_HEIGHT = 46;

function toX(position) {
  return CONVEYOR_X + position * PX_PER_UNIT;
}

export function WorldView({ state }) {
  const stationX = toX(STATION_POSITION);
  // Defensive, not just optional-chained: a non-array `bottles` (or a
  // missing/NaN fillLevel below) would otherwise throw during render and
  // take down the whole app — there's no error boundary anywhere in this
  // tree (App.jsx), so one malformed state_update would blank the page.
  const bottles = Array.isArray(state?.bottles) ? state.bottles : [];

  return (
    <div className="world-view">
      <svg
        className="world-view__scene"
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        role="img"
        aria-label="World view of the bottle-filling line"
      >
        <line
          x1={stationX}
          y1={CONVEYOR_Y - 60}
          x2={stationX}
          y2={CONVEYOR_Y + 10}
          className="station-marker"
        />

        <g transform={`translate(${stationX}, ${CONVEYOR_Y - 70})`}>
          <rect
            x={-6}
            y={0}
            width={12}
            height={20}
            rx={2}
            className={state?.NOZZLE ? 'nozzle nozzle--open' : 'nozzle'}
          />
          {state?.NOZZLE && (
            <line x1={0} y1={20} x2={0} y2={34} className="nozzle-stream" />
          )}
        </g>

        <rect
          x={CONVEYOR_X}
          y={CONVEYOR_Y}
          width={CONVEYOR_WIDTH}
          height={10}
          rx={3}
          className={state?.MOTOR ? 'conveyor conveyor--running' : 'conveyor'}
        />

        {bottles.map((bottle, i) => {
          const fillLevel = Number.isFinite(bottle?.fillLevel) ? bottle.fillLevel : 0;
          // Clamped to [0, 1]: a fillLevel past BOTTLE_CAPACITY (or NaN,
          // via the guard above) would otherwise draw the fill bar taller
          // than the bottle itself, or as an invalid SVG height.
          const fillRatio = Math.min(1, Math.max(0, fillLevel / BOTTLE_CAPACITY));
          const fillHeight = BOTTLE_HEIGHT * fillRatio;
          const position = Number.isFinite(bottle?.position) ? bottle.position : 0;
          const x = toX(position) - BOTTLE_WIDTH / 2;
          const y = CONVEYOR_Y - BOTTLE_HEIGHT;
          return (
            <g key={i}>
              <rect
                x={x}
                y={y}
                width={BOTTLE_WIDTH}
                height={BOTTLE_HEIGHT}
                rx={4}
                className="bottle"
              />
              <rect
                x={x + 2}
                y={y + BOTTLE_HEIGHT - fillHeight - 2}
                width={BOTTLE_WIDTH - 4}
                height={fillHeight}
                className="bottle-fill"
              />
            </g>
          );
        })}

        <g transform={`translate(${stationX + 20}, ${CONVEYOR_Y - 90})`}>
          <circle r={5} className={state?.CONTACT ? 'lamp lamp--on' : 'lamp'} />
          <text x={10} y={4} className="lamp-label">CONTACT</text>
        </g>
        <g transform={`translate(${stationX + 20}, ${CONVEYOR_Y - 74})`}>
          <circle r={5} className={state?.LEVEL ? 'lamp lamp--on' : 'lamp'} />
          <text x={10} y={4} className="lamp-label">LEVEL</text>
        </g>
      </svg>
    </div>
  );
}
