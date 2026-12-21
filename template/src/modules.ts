import { homeAssistant } from '@housekey/home-assistant';

// Your modules. src/worker.ts and src/server.ts both load this list.
export const modules = [
  homeAssistant(), // the same as { groups: { home: { label: 'housekey', name: 'Home' } } }
];
