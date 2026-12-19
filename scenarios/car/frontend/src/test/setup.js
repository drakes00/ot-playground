import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';

// Without vitest's `globals: true`, @testing-library/react's automatic
// afterEach cleanup has nothing to hook into, so each render() leaks
// into the next test's DOM — do it explicitly instead.
afterEach(() => {
  cleanup();
});
