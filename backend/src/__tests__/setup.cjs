// Global test setup for backend
beforeAll(async () => {
  // Setup any global test configuration
});

afterAll(async () => {
  // Cleanup after all tests
});

// The spare-time second round is tested on its own (twoProviders.test.js).
process.env.MULTI_AGENT_MIN_QUALITY_MS = '0'
