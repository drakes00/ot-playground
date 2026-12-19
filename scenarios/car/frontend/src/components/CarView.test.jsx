import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CarView } from './CarView';

function snapshot(overrides = {}) {
  return {
    scenario: 'car',
    time_s: 12,
    driver: { accel: 30, brake: 0, steering: 0, ignition: 2 },
    truth: { speed_kph: 50.4, rpm: 2100, running: true, torque_nm: 75, heading_deg: 0, x_m: 0, y_m: 0, brake_pressure_bar: 0 },
    dashboard: {
      vehicle_speed_kph: 49.9,
      rpm: 2100,
      steering_angle_deg: 0,
      brake_pressure_bar: 0,
      torque_nm: 75,
      running: 1,
      ignition_state: 2,
    },
    bus: {
      load: 0.17,
      frames: [
        { id: '0x100', name: 'PEDALS', per_second: 100 },
        { id: '0x7E5', name: null, per_second: 40 },
      ],
      error_frames: 0,
      undecodable: 0,
      foreign_frames: 0,
      foreign_ids: [],
      nodes: { ENGINE: { state: 'error-active', tec: 0, rec: 0, dropped: 0 }, EXTERNAL: { state: 'bus-off', tec: 256, rec: 0, dropped: 9 } },
    },
    ...overrides,
  };
}

describe('CarView', () => {
  it('waits for the first snapshot', () => {
    render(<CarView state={null} connected sendCommand={() => {}} />);
    expect(screen.getByText(/Waiting for the simulator/)).toBeInTheDocument();
  });

  it('shows what the dashboard decoded, and the true value next to it', () => {
    render(<CarView state={snapshot()} connected sendCommand={() => {}} />);
    expect(screen.getByTestId('Speed-value')).toHaveTextContent('50 km/h');
    expect(screen.getByText('actual: 50 km/h')).toBeInTheDocument();
    expect(screen.getByTestId('Engine-value')).toHaveTextContent('2100 rpm');
  });

  it('shows --- for a stale dashboard value while the real speed is still shown', () => {
    const state = snapshot();
    state.dashboard.vehicle_speed_kph = null;
    render(<CarView state={state} connected sendCommand={() => {}} />);
    expect(screen.getByTestId('Speed-value')).toHaveTextContent('---');
    expect(screen.getByText('actual: 50 km/h')).toBeInTheDocument();
  });

  it('shows the bus statistics and node states', () => {
    render(<CarView state={snapshot()} connected sendCommand={() => {}} />);
    expect(screen.getByText(/17 % load/)).toBeInTheDocument();
    expect(screen.getByText('PEDALS')).toBeInTheDocument();
    expect(screen.getByText('unknown')).toBeInTheDocument();
    expect(screen.getByText('bus-off')).toBeInTheDocument();
  });

  it('offers Stop while the ignition is on and Start while it is off', async () => {
    const sendCommand = vi.fn();
    const user = userEvent.setup();
    const { rerender } = render(<CarView state={snapshot()} connected sendCommand={sendCommand} />);
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(sendCommand).toHaveBeenCalledWith('IGNITION', 0);

    const off = snapshot();
    off.driver.ignition = 0;
    rerender(<CarView state={off} connected sendCommand={sendCommand} />);
    await user.click(screen.getByRole('button', { name: 'Start' }));
    expect(sendCommand).toHaveBeenLastCalledWith('IGNITION', 2);
  });

  it('starts the sliders at the server values and sends the new value when one moves', () => {
    const sendCommand = vi.fn();
    render(<CarView state={snapshot()} connected sendCommand={sendCommand} />);
    const sliders = screen.getAllByRole('slider');
    expect(sliders[0]).toHaveValue('30'); // accelerator
    fireEvent.change(sliders[1], { target: { value: '40' } });
    expect(sendCommand).toHaveBeenCalledWith('BRAKE', 40);
    expect(sliders[1]).toHaveValue('40'); // keeps the user's value
  });

  it('has sliders for the pedals only; steering uses arrows', () => {
    render(<CarView state={snapshot()} connected sendCommand={() => {}} />);
    expect(screen.getAllByRole('slider')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Steer left' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Steer right' })).toBeInTheDocument();
  });

  it('steers by one step per click and shows the angle', async () => {
    const sendCommand = vi.fn();
    const user = userEvent.setup();
    render(<CarView state={snapshot()} connected sendCommand={sendCommand} />);
    expect(screen.getByTestId('steering-value')).toHaveTextContent('0°');
    await user.click(screen.getByRole('button', { name: 'Steer right' }));
    expect(sendCommand).toHaveBeenLastCalledWith('STEERING', 30);
    await user.click(screen.getByRole('button', { name: 'Steer right' }));
    expect(sendCommand).toHaveBeenLastCalledWith('STEERING', 60);
    expect(screen.getByTestId('steering-value')).toHaveTextContent('60°');
    await user.click(screen.getByRole('button', { name: 'Steer left' }));
    expect(sendCommand).toHaveBeenLastCalledWith('STEERING', 30);
  });

  it('steers left from the middle with a negative angle', async () => {
    const sendCommand = vi.fn();
    render(<CarView state={snapshot()} connected sendCommand={sendCommand} />);
    await userEvent.click(screen.getByRole('button', { name: 'Steer left' }));
    expect(sendCommand).toHaveBeenCalledWith('STEERING', -30);
  });

  it('does not go past the steering lock', async () => {
    const sendCommand = vi.fn();
    const state = snapshot();
    state.driver.steering = 530;
    render(<CarView state={state} connected sendCommand={sendCommand} />);
    await userEvent.click(screen.getByRole('button', { name: 'Steer right' }));
    expect(sendCommand).toHaveBeenCalledWith('STEERING', 540);
  });

  it('puts the steering back to the middle with Center', async () => {
    const sendCommand = vi.fn();
    const state = snapshot();
    state.driver.steering = 210;
    render(<CarView state={state} connected sendCommand={sendCommand} />);
    expect(screen.getByTestId('steering-value')).toHaveTextContent('210°');
    await userEvent.click(screen.getByRole('button', { name: 'Center steering' }));
    expect(sendCommand).toHaveBeenCalledWith('STEERING', 0);
    expect(screen.getByTestId('steering-value')).toHaveTextContent('0°');
  });

  it('warns when frames were written directly on the bus interface', () => {
    const state = snapshot();
    state.bus.foreign_frames = 3;
    state.bus.foreign_ids = ['0x555'];
    render(<CarView state={state} connected sendCommand={() => {}} />);
    expect(screen.getByRole('alert')).toHaveTextContent('0x555');
  });

  it('has no warning otherwise', () => {
    render(<CarView state={snapshot()} connected sendCommand={() => {}} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
