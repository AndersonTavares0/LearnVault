import { defineConfig } from '@playwright/test';

export default defineConfig({
	testDir: './tests/e2e',
	// Every test starts its own server, database and library, so tests can run side by side.
	fullyParallel: true,
	workers: 4,
	// Retries collect a trace of a flaky test; the run still fails. A committed `test.only` fails it too.
	retries: process.env.CI ? 2 : 0,
	failOnFlakyTests: !!process.env.CI,
	forbidOnly: !!process.env.CI,
	use: {
		baseURL: 'http://127.0.0.1',
		// Test servers take any free port, and Chromium refuses to open some of them (1720, 6000, 10080…).
		launchOptions: { args: ['--explicitly-allowed-ports=1719,1720,1723,2049,3659,4045,4190,5060,5061,6000,6566,6665,6666,6667,6668,6669,6679,6697,10080'] },
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
		video: 'retain-on-failure'
	},
	reporter: process.env.CI ? [['line'], ['junit', { outputFile: 'test-results/e2e.xml' }]] : 'list'
});
