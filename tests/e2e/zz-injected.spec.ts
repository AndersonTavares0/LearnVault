// Temporary: proves a flaky test now fails CI. Removed in the next commit.
import { expect, test } from '@playwright/test';
test('injected flaky test', ({}, info) => { expect(info.retry).toBeGreaterThan(0); });
