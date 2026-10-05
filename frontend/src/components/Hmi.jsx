import './Hmi.css';

// HMI (ARCHITECTURE.md §3.6): Run/Stop control + a read-only view of the
// current register/process state. Manual override of individual
// actuators (MOTOR/NOZZLE) is explicitly out of scope for the initial
// implementation — RUN is the only legitimate operator command sent from
// here (server.js only accepts a 'command' for the RUN tag).
const TAGS = [
  { key: 'RUN', label: 'RUN', kind: 'Coil' },
  { key: 'MOTOR', label: 'MOTOR', kind: 'Coil' },
  { key: 'NOZZLE', label: 'NOZZLE', kind: 'Coil' },
  { key: 'MOTOR_MAINTENANCE', label: 'MOTOR_MAINTENANCE', kind: 'Coil' },
  { key: 'NOZZLE_MAINTENANCE', label: 'NOZZLE_MAINTENANCE', kind: 'Coil' },
  { key: 'LEVEL', label: 'LEVEL', kind: 'Discrete Input' },
  { key: 'CONTACT', label: 'CONTACT', kind: 'Discrete Input' },
];

export function Hmi({ state, connected, sendCommand }) {
  const running = Boolean(state?.RUN);
  const tamperWarning = Boolean(state?.tamperWarning);

  return (
    <div className="hmi">
      {tamperWarning && (
        <div className="hmi__warning" role="alert">
          ⚠ Unusually frequent RUN writes detected — RUN may be under
          automated control from another client, not just this HMI.
        </div>
      )}

      <button
        type="button"
        className={running ? 'hmi__button hmi__button--stop' : 'hmi__button hmi__button--run'}
        disabled={!connected}
        onClick={() => sendCommand('RUN', !running)}
      >
        {running ? 'Stop' : 'Run'}
      </button>

      <table className="hmi__table">
        <tbody>
          {TAGS.map(({ key, label, kind }) => (
            <tr key={key}>
              <td>{label}</td>
              <td className="hmi__kind">{kind}</td>
              <td>
                <span className={state?.[key] ? 'tag tag--on' : 'tag tag--off'}>
                  {state ? (state[key] ? 'ON' : 'OFF') : '—'}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
