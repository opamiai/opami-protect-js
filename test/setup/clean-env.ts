// Runs before each test file (vitest setupFiles, TS-10): a value in the shell or CI never changes the URL the tests see.
delete process.env.OPAMI_BASE_URL;
