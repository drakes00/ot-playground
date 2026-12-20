import { useSimulationSocket } from './hooks/useSimulationSocket';
import { CarView } from './components/CarView';
import './App.css';

function App() {
  const { state, connected, sendCommand } = useSimulationSocket();

  return (
    <div className="app">
      <header className="app__header">
        <h1>OT Playground - Car</h1>
        <p>Car on a CAN bus</p>
        <div className="app__status">
          <span className={`dot ${connected ? 'dot--ok' : 'dot--off'}`} />
          {connected ? 'Connected to backend' : 'Connecting…'}
        </div>
      </header>
      <main>
        <CarView state={state} connected={connected} sendCommand={sendCommand} />
      </main>
    </div>
  );
}

export default App;
