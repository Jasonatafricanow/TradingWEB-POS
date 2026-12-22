#!/usr/bin/env node
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const FORBIDDEN_MOCK_MARKERS = [
  'MockDataSource',
  'zhangsan@store.com',
  'lisi@store.com',
  'xiaoming@example.com',
  'mock-product-',
  'TS-BLK-M',
  '6901234500011',
  '经典T恤',
  '精品咖啡豆 250g',
];

export function findForbiddenMockMarkers(bundleSource) {
  return FORBIDDEN_MOCK_MARKERS.filter((marker) => bundleSource.includes(marker));
}

function runCli() {
  const bundleArg = process.argv[2] || '.expo-audit/index.android.bundle';
  const bundlePath = resolve(process.cwd(), bundleArg);

  if (process.env.EXPO_PUBLIC_ENABLE_MOCK === 'true') {
    console.log(`[bundle-check] EXPO_PUBLIC_ENABLE_MOCK=true — skipping mock exclusion check for ${bundleArg}.`);
    return;
  }

  if (!existsSync(bundlePath)) {
    console.error(`[bundle-check] FAIL: Android bundle not found at ${bundlePath}`);
    process.exit(1);
  }

  const bundleSource = readFileSync(bundlePath, 'utf8');
  const found = findForbiddenMockMarkers(bundleSource);
  if (found.length > 0) {
    console.error(
      `[bundle-check] FAIL: production Android bundle (${bundleArg}) leaked MockDataSource / demo markers: ${found.join(', ')}`,
    );
    process.exit(1);
  }

  console.log(
    `[bundle-check] PASS: 0 MockDataSource / demo markers in ${bundleArg} (${bundleSource.length} bytes)`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  runCli();
}
