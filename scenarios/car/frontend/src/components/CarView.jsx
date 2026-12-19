import { useState } from 'react';
import './CarView.css';

// Car scenario GUI (../../../ARCHITECTURE.md §7). Renders what the backend sends
// and sends driver inputs as commands; the backend writes them to the
// pedals/steering/ignition ECUs as sensor values, never as CAN frames.

const SPEED_MAX_KPH = 240;
const RPM_MAX = 8000;
const STEERING_LIMIT_DEG = 540;

function Gauge({ label, unit, value, max, truth }) {
  const stale = value === null || value === undefined;
  const clamped = stale ? 0 : Math.min(Math.max(value, 0), max);
  const angle = -90 + (clamped / max) * 180;
  return (
    <div className="gauge" aria-label={`${label} gauge`}>
      <svg viewBox="0 0 120 70" className="gauge__dial">
        <path d="M 10 62 A 50 50 0 0 1 110 62" className="gauge__arc" />
        <line
          x1="60"
          y1="62"
          x2="60"
          y2="20"
          className={stale ? 'gauge__needle gauge__needle--stale' : 'gauge__needle'}
          transform={`rotate(${angle} 60 62)`}
        />
      </svg>
      <div className="gauge__value" data-testid={`${label}-value`}>
        {stale ? '---' : Math.round(value)}
        <span className="gauge__unit"> {unit}</span>
      </div>
      <div className="gauge__label">{label}</div>
      <div className="gauge__truth">
        actual: {Math.round(truth)} {unit}
      </div>
    </div>
  );
}

function Slider({ label, min, max, value, onChange }) {
  return (
    <label className="car__slider">
      <span>{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="car__slider-value">{Math.round(value)}</span>
    </label>
  );
}

export function CarView({ state, connected, sendCommand }) {
  // A control the user has moved keeps the user's value; before that it
  // follows the server, so a page reload shows the current inputs.
  const [local, setLocal] = useState({});
  if (!state) return <div className="car">Waiting for the simulator…</div>;

  const { driver, truth, dashboard, bus } = state;
  const shown = (key) => local[key] ?? driver[key];
  const set = (key, tag) => (value) => {
    setLocal((previous) => ({ ...previous, [key]: value }));
    sendCommand(tag, value);
  };
  const ignitionOn = driver.ignition >= 2;
  const nodes = Object.entries(bus.nodes);

  return (
    <div className="car">
      {bus.foreign_frames > 0 && (
        <div className="car__warning" role="alert">
          ⚠ {bus.foreign_frames} frame(s) were written directly on the bus interface
          ({bus.foreign_ids.join(', ')}), without arbitration.
        </div>
      )}

      <section className="car__dials">
        <Gauge label="Speed" unit="km/h" value={dashboard.vehicle_speed_kph} max={SPEED_MAX_KPH} truth={truth.speed_kph} />
        <Gauge label="Engine" unit="rpm" value={dashboard.rpm} max={RPM_MAX} truth={truth.rpm} />
      </section>

      <section className="car__controls">
        <button
          type="button"
          className={ignitionOn ? 'car__button car__button--stop' : 'car__button car__button--run'}
          disabled={!connected}
          onClick={() => sendCommand('IGNITION', ignitionOn ? 0 : 2)}
        >
          {ignitionOn ? 'Stop' : 'Start'}
        </button>
        <span className={truth.running ? 'car__tag car__tag--on' : 'car__tag car__tag--off'}>
          Engine {truth.running ? 'running' : 'stopped'}
        </span>
        <Slider label="Accelerator" min={0} max={100} value={shown('accel')} onChange={set('accel', 'ACCEL')} />
        <Slider label="Brake" min={0} max={100} value={shown('brake')} onChange={set('brake', 'BRAKE')} />
        <Slider
          label="Steering"
          min={-STEERING_LIMIT_DEG}
          max={STEERING_LIMIT_DEG}
          value={shown('steering')}
          onChange={set('steering', 'STEERING')}
        />
      </section>

      <section className="car__bus">
        <h2>CAN bus — {Math.round(bus.load * 100)} % load</h2>
        <table className="car__table">
          <thead>
            <tr>
              <th>ID</th>
              <th>Message</th>
              <th>Frames/s</th>
            </tr>
          </thead>
          <tbody>
            {bus.frames.map((row) => (
              <tr key={row.id}>
                <td>{row.id}</td>
                <td>{row.name ?? 'unknown'}</td>
                <td>{row.per_second}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table className="car__table">
          <thead>
            <tr>
              <th>Node</th>
              <th>State</th>
              <th>TEC</th>
              <th>REC</th>
              <th>Dropped</th>
            </tr>
          </thead>
          <tbody>
            {nodes.map(([name, node]) => (
              <tr key={name}>
                <td>{name}</td>
                <td>
                  <span className={node.state === 'error-active' ? 'car__tag car__tag--on' : 'car__tag car__tag--off'}>{node.state}</span>
                </td>
                <td>{node.tec}</td>
                <td>{node.rec}</td>
                <td>{node.dropped}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="car__note">
          {bus.error_frames} error frame(s), {bus.undecodable} frame(s) ignored by receivers.
        </p>
      </section>
    </div>
  );
}
