import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Hmi } from './Hmi';

const allOff = {
  RUN: false,
  MOTOR: false,
  NOZZLE: false,
  MOTOR_MAINTENANCE: false,
  NOZZLE_MAINTENANCE: false,
  LEVEL: false,
  CONTACT: false,
};

describe('Hmi', () => {
  it('shows a Run button and all-OFF tags when RUN is false', () => {
    render(<Hmi state={allOff} connected sendCommand={() => {}} />);
    expect(screen.getByRole('button', { name: 'Run' })).toBeInTheDocument();
    expect(screen.getAllByText('OFF')).toHaveLength(7);
  });

  it('shows a Stop button and the current ON/OFF mix when RUN is true', () => {
    const state = { ...allOff, RUN: true, MOTOR: true };
    render(<Hmi state={state} connected sendCommand={() => {}} />);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.getAllByText('ON')).toHaveLength(2); // RUN, MOTOR
    expect(screen.getAllByText('OFF')).toHaveLength(5); // NOZZLE, MOTOR_MAINTENANCE, NOZZLE_MAINTENANCE, LEVEL, CONTACT
  });

  it('sends a RUN command with the toggled value when clicked', async () => {
    const sendCommand = vi.fn();
    const user = userEvent.setup();
    render(<Hmi state={allOff} connected sendCommand={sendCommand} />);

    await user.click(screen.getByRole('button', { name: 'Run' }));
    expect(sendCommand).toHaveBeenCalledWith('RUN', true);
  });

  it('sends the opposite value to stop a running plant', async () => {
    const sendCommand = vi.fn();
    const user = userEvent.setup();
    render(<Hmi state={{ ...allOff, RUN: true }} connected sendCommand={sendCommand} />);

    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(sendCommand).toHaveBeenCalledWith('RUN', false);
  });

  it('disables the button when not connected', () => {
    render(<Hmi state={allOff} connected={false} sendCommand={() => {}} />);
    expect(screen.getByRole('button', { name: 'Run' })).toBeDisabled();
  });

  it('renders "—" placeholders before any state has arrived', () => {
    render(<Hmi state={null} connected={false} sendCommand={() => {}} />);
    expect(screen.getAllByText('—')).toHaveLength(7);
  });

  it('shows no tamper warning when tamperWarning is falsy or absent', () => {
    render(<Hmi state={allOff} connected sendCommand={() => {}} />);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a tamper warning banner when the backend flags tamperWarning', () => {
    render(<Hmi state={{ ...allOff, tamperWarning: true }} connected sendCommand={() => {}} />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
