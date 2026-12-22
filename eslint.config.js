const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  ...expoConfig,
  {
    ignores: ['android/**', 'ios/**', '.expo/**', '.expo-audit/**'],
  },
  {
    rules: {
      'no-useless-catch': 'error',
    },
  },
  {
    files: ['app/**/*.{ts,tsx,js,jsx}', 'src/**/*.{ts,tsx,js,jsx}'],
    ignores: [
      'app/settings/hardware.tsx',
      'src/hardware/printer/transports/index.ts',
    ],
    rules: {
      'no-empty': 'error',
    },
  },
  {
    files: ['app/**/*.{ts,tsx}', 'src/**/*.{ts,tsx}'],
    ignores: [
      'app/(tabs)/more.tsx',
      'app/checkout.tsx',
      'app/order/\\[id\\].tsx',
      'app/settings/hardware.tsx',
      'src/api/adapters/__tests__/tradingweb.task11.test.ts',
      'src/api/adapters/__tests__/tradingweb.test.ts',
      'src/api/adapters/tradingweb.ts',
      'src/components/HidScannerListener.tsx',
      'src/hardware/__tests__/receipt.test.ts',
      'src/hardware/printer/transports/index.ts',
      'src/services/__tests__/posInventoryRequests.test.ts',
      'src/stores/__tests__/audit-upload.test.ts',
      'src/stores/__tests__/shift.test.ts',
      'src/stores/settings.ts',
      'src/test/__tests__/autoSync.native.test.tsx',
      'src/test/__tests__/product-inventory.native.test.tsx',
      'src/test/__tests__/security-screens.native.test.tsx',
    ],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
    },
  },
  {
    files: [
      'app/settings/hardware.tsx',
      'src/api/adapters/tradingweb.ts',
      'src/api/index.ts',
      'src/hardware/printer/drivers/SystemPrinter.ts',
      'src/hardware/printer/encoders/gbk.ts',
      'src/hardware/printer/transports/index.ts',
      'src/hardware/scanner/BleScanner.ts',
      'src/test/setup.native.ts',
    ],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
]);
