# frontend (placeholder)

Not started yet — planned for Week 4 (see `../ARCHITECTURE.md` and
`schedule.md` in the project notes). Will be a React app with two views:

- **World View** — 2D render of the physical process (bottle-filling line),
  driven entirely by `state_update` WebSocket messages from the backend.
- **HMI** — monitoring/control panel (Run/Stop), same WebSocket connection.

See `../ARCHITECTURE.md` §3.5/§3.6 and §5.2 for the message format both
views will consume.
