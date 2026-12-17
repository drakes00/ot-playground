import { useSimulationSocket } from './hooks/useSimulationSocket';
import { WorldView } from './components/WorldView';
import { Hmi } from './components/Hmi';
import { CarView } from './components/CarView';
import './App.css';

function App() {
  const { state, connected, sendCommand } = useSimulationSocket();
  // The car backend marks its snapshots with scenario: 'car'; the plant's
  // snapshots have no such field.
  const isCar = state?.scenario === 'car';

  return (
    <div className="app">
      <header className="app__header">
        <h1>VirtuaPlant Web</h1>
        <p>{isCar ? 'Car on a CAN bus' : 'Bottle-filling line'}</p>
        <div className="app__status">
          <span className={`dot ${connected ? 'dot--ok' : 'dot--off'}`} />
          {connected ? 'Connected to backend' : 'Connecting…'}
        </div>
      </header>
      <main>
        {isCar ? (
          <CarView state={state} connected={connected} sendCommand={sendCommand} />
        ) : (
          <>
            <WorldView state={state} connected={connected} />
            <Hmi state={state} connected={connected} sendCommand={sendCommand} />
          </>
        )}
      </main>
    </div>
  );
}

export default App;
