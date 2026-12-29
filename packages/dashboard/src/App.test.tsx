import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';

describe('dashboard', () => {
  it('renders the placeholder page', () => {
    const html = renderToString(<App />);
    expect(html).toContain('Agent Checkpost');
    expect(html).toContain('Nothing to show yet.');
  });
});
