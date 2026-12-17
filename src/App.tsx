import { SandboxApp } from './environments/physics-sandbox/SandboxApp';

/**
 * Environment registry. Stage 1 ships the physics sandbox; the full port
 * environment will be added alongside it, and the sandbox stays as a
 * permanent development environment (spec §32.3).
 */
export function App() {
  return <SandboxApp />;
}
