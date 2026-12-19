import { useState } from 'react';
import { pixelsPerMeter } from './topViewScale';
import './TopView.css';

// Top view of the car with a follow camera: the car stays at a fixed place
// on screen, pointing up, and the ground (grid and trail) moves and rotates
// around it. Position and heading come from the backend's physics
// (scenarios/car/backend/physics.py): x east and y north in metres, heading
// in degrees clockwise from north. This component only draws.

const VIEW_W = 360;
const VIEW_H = 360;
const CENTER_X = VIEW_W / 2;
const CENTER_Y = VIEW_H * 0.62; // below the middle, to see more of the road ahead
const GRID_M = 10;
const TRAIL_MAX_POINTS = 200; // about 20 s of snapshots at 10 per second
const TRAIL_MIN_STEP_M = 0.5; // a stopped car adds nothing to the trail
const TRAIL_JUMP_M = 100; // a bigger jump means the simulator restarted
const STEERING_RATIO = 15; // steering wheel degrees per road wheel degree, as in physics.py
const CAR_W = 22;
const CAR_L = 48;
const WHEEL_W = 5;
const WHEEL_L = 11;

// The trail is derived while rendering: when the position changes, the next
// trail is computed from the previous one (no effect, so no extra render).
function useTrail(x, y) {
  const [trail, setTrail] = useState(() => [[x, y]]);
  const last = trail[trail.length - 1];
  const distance = Math.hypot(x - last[0], y - last[1]);
  let next = trail;
  if (distance > TRAIL_JUMP_M) next = [[x, y]];
  else if (distance >= TRAIL_MIN_STEP_M) next = [...trail, [x, y]].slice(-TRAIL_MAX_POINTS);
  if (next !== trail) setTrail(next);
  return trail;
}

function Wheel({ id, x, y, angle = 0 }) {
  return (
    <rect
      data-testid={id}
      className="topview__wheel"
      x={-WHEEL_W / 2}
      y={-WHEEL_L / 2}
      width={WHEEL_W}
      height={WHEEL_L}
      transform={`translate(${x} ${y}) rotate(${angle})`}
    />
  );
}

export function TopView({ truth, steering }) {
  const { x_m: x, y_m: y, heading_deg: heading, speed_kph: speed } = truth;
  const trail = useTrail(x, y);
  const scale = pixelsPerMeter(speed);
  const roadWheelAngle = steering / STEERING_RATIO;

  // Grid lines covering the visible area, in world coordinates.
  const radius = (Math.max(VIEW_W, VIEW_H) * 0.8) / scale;
  const gridLines = [];
  for (let i = Math.floor((x - radius) / GRID_M); i <= Math.ceil((x + radius) / GRID_M); i += 1) {
    gridLines.push({ key: `x${i}`, x1: i * GRID_M, y1: y - radius, x2: i * GRID_M, y2: y + radius });
  }
  for (let j = Math.floor((y - radius) / GRID_M); j <= Math.ceil((y + radius) / GRID_M); j += 1) {
    gridLines.push({ key: `y${j}`, x1: x - radius, y1: j * GRID_M, x2: x + radius, y2: j * GRID_M });
  }
  const trailPoints = [...trail, [x, y]].map(([px, py]) => `${px},${py}`).join(' ');

  return (
    <div className="topview">
      <svg viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="img" aria-label="Top view of the car">
        <rect className="topview__ground" width={VIEW_W} height={VIEW_H} />
        <g
          data-testid="world"
          transform={`translate(${CENTER_X} ${CENTER_Y}) rotate(${-heading}) scale(${scale} ${-scale}) translate(${-x} ${-y})`}
        >
          {gridLines.map(({ key, ...line }) => (
            <line key={key} className="topview__grid" vectorEffect="non-scaling-stroke" {...line} />
          ))}
          <polyline className="topview__trail" vectorEffect="non-scaling-stroke" points={trailPoints} />
        </g>

        <g transform={`translate(${CENTER_X} ${CENTER_Y})`}>
          <rect className="topview__body" x={-CAR_W / 2} y={-CAR_L / 2} width={CAR_W} height={CAR_L} rx="5" />
          <rect className="topview__windshield" x={-CAR_W / 2 + 3} y={-CAR_L / 2 + 9} width={CAR_W - 6} height="9" rx="2" />
          <Wheel id="front-left-wheel" x={-CAR_W / 2 - 1} y={-CAR_L / 2 + 11} angle={roadWheelAngle} />
          <Wheel id="front-right-wheel" x={CAR_W / 2 + 1} y={-CAR_L / 2 + 11} angle={roadWheelAngle} />
          <Wheel id="rear-left-wheel" x={-CAR_W / 2 - 1} y={CAR_L / 2 - 11} />
          <Wheel id="rear-right-wheel" x={CAR_W / 2 + 1} y={CAR_L / 2 - 11} />
        </g>

        <g data-testid="compass" transform={`translate(${VIEW_W - 28} 30) rotate(${-heading})`}>
          <circle className="topview__compass" r="16" />
          <path className="topview__north" d="M 0 -13 L 5 3 L 0 0 L -5 3 Z" />
          <text className="topview__north-label" y="-18" textAnchor="middle">
            N
          </text>
        </g>
      </svg>
      <div className="topview__readout">
        heading {Math.round(heading)}° · x {Math.round(x)} m · y {Math.round(y)} m
      </div>
    </div>
  );
}
