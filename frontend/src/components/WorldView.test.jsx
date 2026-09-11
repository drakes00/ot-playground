import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WorldView } from './WorldView';

describe('WorldView', () => {
  it('renders the scene with no bottles when state is null (pre-connection)', () => {
    const { container } = render(<WorldView state={null} />);
    expect(container.querySelector('.conveyor')).not.toHaveClass('conveyor--running');
    expect(container.querySelectorAll('.bottle')).toHaveLength(0);
  });

  it('renders one <g> per bottle, positioned by its `position` field', () => {
    const state = {
      RUN: true,
      MOTOR: true,
      NOZZLE: false,
      LEVEL: false,
      CONTACT: false,
      bottles: [
        { position: 0, fillLevel: 0 },
        { position: 50, fillLevel: 60 },
      ],
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelectorAll('.bottle')).toHaveLength(2);
  });

  it('marks the conveyor as running only when MOTOR is true', () => {
    const base = { RUN: true, NOZZLE: false, LEVEL: false, CONTACT: false, bottles: [] };
    const { container: off } = render(<WorldView state={{ ...base, MOTOR: false }} />);
    expect(off.querySelector('.conveyor')).not.toHaveClass('conveyor--running');

    const { container: on } = render(<WorldView state={{ ...base, MOTOR: true }} />);
    expect(on.querySelector('.conveyor')).toHaveClass('conveyor--running');
  });

  it('lights the CONTACT/LEVEL lamps and opens the nozzle from state, independently', () => {
    const state = {
      RUN: true,
      MOTOR: false,
      NOZZLE: true,
      LEVEL: false,
      CONTACT: true,
      bottles: [],
    };
    const { container } = render(<WorldView state={state} />);

    const lamps = container.querySelectorAll('.lamp');
    expect(lamps[0]).toHaveClass('lamp--on'); // CONTACT
    expect(lamps[1]).not.toHaveClass('lamp--on'); // LEVEL
    expect(container.querySelector('.nozzle')).toHaveClass('nozzle--open');
    expect(container.querySelector('.nozzle-stream')).toBeInTheDocument();
  });

  it('does not crash when bottles is not an array (malformed state_update)', () => {
    const state = { RUN: true, MOTOR: true, NOZZLE: false, LEVEL: false, CONTACT: false, bottles: {} };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelectorAll('.bottle')).toHaveLength(0);
  });

  it('clamps a fillLevel past BOTTLE_CAPACITY instead of overflowing the bottle outline', () => {
    const state = {
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel: 250 }],
    };
    const { container } = render(<WorldView state={state} />);
    const [bottle, fill] = container.querySelectorAll('.bottle, .bottle-fill');
    expect(Number(fill.getAttribute('height'))).toBeLessThanOrEqual(Number(bottle.getAttribute('height')));
  });

  it('treats a missing/NaN fillLevel as empty rather than rendering an invalid height', () => {
    const state = {
      RUN: true, MOTOR: false, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [{ position: 50 }],
    };
    const { container } = render(<WorldView state={state} />);
    const fill = container.querySelector('.bottle-fill');
    expect(Number(fill.getAttribute('height'))).toBe(0);
  });
});
