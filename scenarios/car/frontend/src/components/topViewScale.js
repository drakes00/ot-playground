// The ground of the top view zooms out with speed, so the motion stays
// readable at 180 km/h: 8 pixels per metre at rest, 2 at 200 km/h and above.
export function pixelsPerMeter(speedKph) {
  return 8 - (6 * Math.min(Math.max(speedKph, 0), 200)) / 200;
}
