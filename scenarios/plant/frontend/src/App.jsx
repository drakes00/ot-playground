import { useSimulationSocket } from './hooks/useSimulationSocket';
import { WorldView } from './components/WorldView';
import { Hmi } from './components/Hmi';
import './App.css';

function App() {
  const { state, connected, sendCommand } = useSimulationSocket();

  return (
    <div className="app">
      <header className="app__header">
        <h1>VirtuaPlant Web</h1>
        <p>Bottle-filling line</p>
        <div className="app__status">
          <span className={`dot ${connected ? 'dot--ok' : 'dot--off'}`} />
          {connected ? 'Connected to backend' : 'Connecting…'}
        </div>
      </header>
      <main className="app__main">
        <WorldView state={state} connected={connected} />
        <Hmi state={state} connected={connected} sendCommand={sendCommand} />
      </main>
    </div>
  );
}

export default App;
