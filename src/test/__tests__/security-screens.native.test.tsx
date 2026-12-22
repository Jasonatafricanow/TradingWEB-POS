import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Alert } from 'react-native';

const mockReplace = jest.fn();
const mockBack = jest.fn();
const mockPush = jest.fn();
let mockPathname = '/settings';
const mockRenderedStackScreens: string[] = [];

const mockLogin = jest.fn();
const mockFetchStaff = jest.fn();
const mockLoadOperatorSession = jest.fn();
const mockLockOperator = jest.fn();

jest.mock('expo-router', () => {
  const ReactModule = jest.requireActual('react');
  const { Text: RnText } = jest.requireActual('react-native');
  const Stack = Object.assign(
    function MockStack({ children }: { children?: React.ReactNode }) {
      return ReactModule.createElement(ReactModule.Fragment, null, children);
    },
    {
      Screen: function MockStackScreen({ name }: { name: string }) {
        mockRenderedStackScreens.push(name);
        return ReactModule.createElement(RnText, { testID: `stack-screen-${name}` }, name);
      },
    },
  );
  return {
    Stack,
    Redirect: () => null,
    usePathname: () => mockPathname,
    useRouter: () => ({ replace: mockReplace, back: mockBack, push: mockPush }),
    useLocalSearchParams: () => ({}),
  };
});

jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));

jest.mock('@/services/operatorSession', () => {
  const actual = jest.requireActual('@/services/operatorSession');
  return {
    ...actual,
    loadOperatorSession: () => mockLoadOperatorSession(),
    lockOperator: () => mockLockOperator(),
    getUsableOperatorSessionStaffId: () => null,
  };
});

jest.mock('@/api', () => {
  const actual = jest.requireActual('@/api');
  return {
    ...actual,
    getDataSource: () => ({
      kind: 'tradingweb',
      login: mockLogin,
      fetchStaff: mockFetchStaff,
      uploadAuditBatch: jest.fn().mockResolvedValue({ accepted: 0, duplicates: 0 }),
      getSourceScope: () => ({
        serverUrl: 'https://store.example.test',
        storeId: 'store-A',
        operatorId: 'staff-1',
        deviceId: 'dev-1',
      }),
    }),
    getDataSourceByKind: () => ({
      kind: 'tradingweb',
      login: mockLogin,
      fetchStaff: mockFetchStaff,
      ping: jest.fn().mockResolvedValue({ ok: true, message: 'ok' }),
    }),
  };
});

// eslint-disable-next-line import/first
import RootLayout from '../../../app/_layout';
// eslint-disable-next-line import/first
import Login from '../../../app/login';
// eslint-disable-next-line import/first
import Settings from '../../../app/settings/index';
// eslint-disable-next-line import/first
import Hardware from '../../../app/settings/hardware';
// eslint-disable-next-line import/first
import Audit from '../../../app/audit';
// eslint-disable-next-line import/first
import Shift from '../../../app/shift';
// eslint-disable-next-line import/first
import { ManagerPinGate } from '@/components/ManagerPinGate';
// eslint-disable-next-line import/first
import { PrinterManager } from '@/hardware/printer/PrinterManager';
// eslint-disable-next-line import/first
import { NetworkTransport } from '@/hardware/printer/transports';
// eslint-disable-next-line import/first
import { I18nProvider } from '@/i18n';
// eslint-disable-next-line import/first
import { useAudit } from '@/stores/audit';
// eslint-disable-next-line import/first
import { useAuth } from '@/stores/auth';
// eslint-disable-next-line import/first
import { useCart } from '@/stores/cart';
// eslint-disable-next-line import/first
import { usePending } from '@/stores/pending';
// eslint-disable-next-line import/first
import { useSettings } from '@/stores/settings';
// eslint-disable-next-line import/first
import { useShift } from '@/stores/shift';

function wrapI18n(ui: React.ReactElement) {
  return <I18nProvider initialLocale="en">{ui}</I18nProvider>;
}

describe('security regression tests for auth gate, cross-store login, role allowlist, and hardware controls', () => {
  beforeEach(async () => {
    mockRenderedStackScreens.length = 0;
    mockReplace.mockReset();
    mockBack.mockReset();
    mockPush.mockReset();
    mockLogin.mockReset();
    mockFetchStaff.mockReset();
    mockLoadOperatorSession.mockReset().mockResolvedValue(null);
    mockLockOperator.mockReset().mockResolvedValue(undefined);
    mockPathname = '/settings';

    await Promise.all([
      useAuth.persist.rehydrate(),
      useSettings.persist.rehydrate(),
      useShift.persist.rehydrate(),
    ]);
    useCart.setState({ lines: [], holds: [], exchange: null });
    usePending.setState({ items: [], syncing: false });
    useAudit.setState({ entries: [], uploadStatuses: {}, uploadState: { status: 'idle', lastError: null } });
    useShift.setState({ open: false, accountingSource: 'local', pendingCashMovement: null, pendingClose: null });
    useSettings.setState({
      dataSource: 'tradingweb',
      serverUrl: 'https://store.example.test',
      storeId: 'store-A',
      pricingVersion: 'pricing-v1',
    });
    useAuth.setState({
      token: null,
      tokenIssuerOrigin: null,
      tokenLoaded: true,
      locked: true,
      currentStaff: null,
      staffList: [],
      loadToken: jest.fn().mockResolvedValue(undefined),
    });
  });

  it('P2-21: RootLayout synchronously blocks protected Stack screens when unauthenticated and redirects to /login', async () => {
    const view = await render(<RootLayout />);

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/login'));
    expect(view.getByTestId('auth-route-gate')).toBeTruthy();
    expect(mockRenderedStackScreens).toEqual([]);
  });

  it('P2-21: RootLayout mounts only the login screen when unauthenticated on /login', async () => {
    mockPathname = '/login';
    const view = await render(<RootLayout />);

    await waitFor(() => expect(view.getByTestId('stack-screen-login')).toBeTruthy());
    expect(mockRenderedStackScreens).toEqual(['login']);
    expect(view.queryByTestId('stack-screen-settings/index')).toBeNull();
  });

  it('P1-22: Login.doConnect aborts and signs out without mutating settings.storeId on cross-store conflict', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    usePending.setState({
      items: [{
        id: 'pending-1',
        idempotencyKey: 'pos-1',
        requestHash: 'hmac-' + 'a'.repeat(64),
        sourceScope: { serverUrl: 'https://store.example.test', storeId: 'store-A', pricingVersion: 'pricing-v1' },
        request: {
          clientRef: 'pos-1',
          staffId: 'staff-a',
          staffName: 'Alice',
          customerId: null,
          customerName: null,
          note: null,
          currency: 'USD',
          items: [],
          discount: null,
          subtotalCents: 100,
          discountCents: 0,
          taxCents: 0,
          totalCents: 100,
          payments: [],
        },
        status: 'pending',
        createdAt: '2026-07-17T00:00:00.000Z',
        firstError: { message: 'offline', status: 0, code: 'NETWORK', retryable: true, occurredAt: '2026-07-17T00:00:00.000Z' },
        lastError: { message: 'offline', status: 0, code: 'NETWORK', retryable: true, occurredAt: '2026-07-17T00:00:00.000Z' },
        attempts: 0,
        lastAttemptAt: null,
        serverOrderId: null,
      }],
    });
    mockLogin.mockResolvedValue({
      token: 'store-b-jwt',
      staff: { id: 'staff-b', name: 'Bob', role: 'staff', pin: null },
    });
    mockFetchStaff.mockResolvedValue([
      { id: 'staff-b', name: 'Bob', role: 'staff', storeId: 'store-B', pin: null },
    ]);

    const view = await render(wrapI18n(<Login />));
    await fireEvent.changeText(view.getByPlaceholderText('staff@example.com'), 'bob@example.test');
    await fireEvent.changeText(view.getByPlaceholderText('••••••••'), 'secret');
    await act(async () => {
      fireEvent.press(view.getByText('Sign in'));
    });

    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith(
      'Cannot switch store',
      expect.any(String),
    ));
    expect(useSettings.getState().storeId).toBe('store-A');
    expect(useAuth.getState().token).toBeNull();
    expect(mockLockOperator).toHaveBeenCalled();
    alertSpy.mockRestore();
  });

  it('P2-21: Settings, Audit, Hardware, and ManagerPinGate fail closed for undefined or unknown roles', async () => {
    useAuth.setState({
      token: 'jwt',
      tokenIssuerOrigin: 'https://store.example.test',
      locked: false,
      currentStaff: { id: 'u1', name: 'Unknown', role: 'operator' as any },
      staffList: [{ id: 'u1', name: 'Unknown', role: 'operator' as any }],
    });

    const settingsView = await render(wrapI18n(<Settings />));
    expect(settingsView.getByTestId('manager-pin-gate-unsupported')).toBeTruthy();

    const auditView = await render(wrapI18n(<Audit />));
    expect(auditView.getByTestId('manager-pin-gate-unsupported')).toBeTruthy();

    const hardwareView = await render(wrapI18n(<Hardware />));
    expect(hardwareView.getByTestId('manager-pin-gate-unsupported')).toBeTruthy();

    const gateView = await render(wrapI18n(
      <ManagerPinGate
        visible
        actionLabel="Test"
        approvalMode="server"
        operation="refund"
        resourceHash={'a'.repeat(64)}
        onClose={jest.fn()}
        onApproved={jest.fn()}
      />,
    ));
    expect(gateView.getByTestId('manager-pin-gate-no-approver')).toBeTruthy();
  });

  it('P1-23: Typing a new serverUrl in Settings does not mutate persisted settings.serverUrl on keystrokes', async () => {
    useAuth.setState({
      token: 'jwt',
      tokenIssuerOrigin: 'https://store.example.test',
      locked: false,
      currentStaff: { id: 'm1', name: 'Manager', role: 'manager' },
      staffList: [{ id: 'm1', name: 'Manager', role: 'manager' }],
    });

    const view = await render(wrapI18n(<Settings />));
    const input = view.getByDisplayValue('https://store.example.test');
    await fireEvent.changeText(input, 'https://attacker.example.test');

    expect(useSettings.getState().serverUrl).toBe('https://store.example.test');
    expect(view.getByText('Save server URL')).toBeTruthy();
  });

  it('P2-22: Manual openDrawer records cash_drawer_open audit entries in both Hardware and Shift screens', async () => {
    const drawerSpy = jest.spyOn(PrinterManager, 'openDrawer').mockResolvedValue(undefined);
    useAuth.setState({
      token: 'jwt',
      tokenIssuerOrigin: 'https://store.example.test',
      locked: false,
      currentStaff: { id: 'm1', name: 'Manager', role: 'manager' },
      staffList: [{ id: 'm1', name: 'Manager', role: 'manager' }],
    });
    useShift.setState({ open: true, openedBy: 'Manager', openedAt: Date.now(), floatCents: 0, movements: [] });

    const hwView = await render(wrapI18n(<Hardware />));
    await act(async () => {
      fireEvent.press(hwView.getByText('打开钱箱'));
    });
    await waitFor(() => expect(useAudit.getState().entries.some((e) => e.action === 'cash_drawer_open')).toBe(true));

    useAudit.setState({ entries: [] });
    const shiftView = await render(wrapI18n(<Shift />));
    await act(async () => {
      fireEvent.press(shiftView.getByText('打开钱箱'));
    });
    await waitFor(() => expect(useAudit.getState().entries.some((e) => e.action === 'cash_drawer_open')).toBe(true));
    expect(drawerSpy).toHaveBeenCalledTimes(2);
    drawerSpy.mockRestore();
  });

  it('P2-22: NetworkTransport.open rejects non-LAN IPs and unsafe ports before opening TCP sockets', async () => {
    await expect(new NetworkTransport('169.254.169.254', 9100).open()).rejects.toThrow();
    await expect(new NetworkTransport('127.0.0.1', 9100).open()).rejects.toThrow();
    await expect(new NetworkTransport('192.168.1.100', 22).open()).rejects.toThrow();
    await expect(new NetworkTransport('192.168.1.100', 6379).open()).rejects.toThrow();
  });
});
