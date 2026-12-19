import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TopView } from './TopView';
import { pixelsPerMeter } from './topViewScale';

const car = (overrides = {}) => ({ x_m: 0, y_m: 0, heading_deg: 0, speed_kph: 0, ...overrides });
const transformOf = (id) => screen.getByTestId(id).getAttribute('transform');

describe('TopView', () => {
  it('draws the car pointing up and the ground unrotated when the heading is north', () => {
    render(<TopView truth={car()} steering={0} />);
    expect(transformOf('world')).toContain('rotate(0)');
    expect(transformOf('front-left-wheel')).toContain('rotate(0)');
  });

  it('rotates the ground opposite to the heading, so the car still points up', () => {
    render(<TopView truth={car({ heading_deg: 90 })} steering={0} />);
    expect(transformOf('world')).toContain('rotate(-90)');
    expect(transformOf('compass')).toContain('rotate(-90)');
  });

  it('turns the front wheels by the steering wheel angle divided by 15, and not the rear ones', () => {
    render(<TopView truth={car()} steering={150} />);
    expect(transformOf('front-left-wheel')).toContain('rotate(10)');
    expect(transformOf('front-right-wheel')).toContain('rotate(10)');
    expect(transformOf('rear-left-wheel')).toContain('rotate(0)');
    render(<TopView truth={car()} steering={-75} />);
    expect(screen.getAllByTestId('front-left-wheel')[1].getAttribute('transform')).toContain('rotate(-5)');
  });

  it('centres the ground on the car position', () => {
    render(<TopView truth={car({ x_m: 120, y_m: 340 })} steering={0} />);
    expect(transformOf('world')).toContain('translate(-120 -340)');
  });

  it('zooms the ground out as the speed rises', () => {
    expect(pixelsPerMeter(0)).toBeGreaterThan(pixelsPerMeter(100));
    expect(pixelsPerMeter(100)).toBeGreaterThan(pixelsPerMeter(200));
    expect(pixelsPerMeter(500)).toBe(pixelsPerMeter(200));
  });

  it('adds a trail while the car moves and ignores a stopped car', () => {
    const { container, rerender } = render(<TopView truth={car()} steering={0} />);
    const points = () => container.querySelector('.topview__trail').getAttribute('points').split(' ').length;
    expect(points()).toBe(2); // the first sample plus the current position
    rerender(<TopView truth={car({ y_m: 0.1 })} steering={0} />);
    expect(points()).toBe(2);
    rerender(<TopView truth={car({ y_m: 5 })} steering={0} />);
    rerender(<TopView truth={car({ y_m: 10 })} steering={0} />);
    expect(points()).toBe(4);
  });

  it('starts a new trail when the position jumps back (simulator restart)', () => {
    const { container, rerender } = render(<TopView truth={car({ y_m: 0 })} steering={0} />);
    for (const y of [50, 100, 150, 200]) rerender(<TopView truth={car({ y_m: y })} steering={0} />);
    const points = () => container.querySelector('.topview__trail').getAttribute('points').split(' ').length;
    expect(points()).toBe(6);
    rerender(<TopView truth={car({ y_m: 0 })} steering={0} />);
    expect(points()).toBe(2);
  });

  it('shows the numeric position and heading', () => {
    render(<TopView truth={car({ x_m: 12.4, y_m: 99.6, heading_deg: 45.2 })} steering={0} />);
    expect(screen.getByText('heading 45° · x 12 m · y 100 m')).toBeInTheDocument();
  });
});
