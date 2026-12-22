import { act, fireEvent, render, waitFor } from '@testing-library/react-native';
import React from 'react';

import type { Order } from '@/api';
import { PrinterManager } from '@/hardware/printer/PrinterManager';
import { I18nProvider } from '@/i18n';
import { useAuth } from '@/stores/auth';
import { useCart } from '@/stores/cart';
import { useSettings } from '@/stores/settings';
import { useShift } from '@/stores/shift';

const mockCreateOrder = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({
    back: jest.fn(),
    push: jest.fn(),
    replace: jest.fn(),
  }),
}));

jest.mock('@/api', () => {
  const actual = jest.requireActual('@/api');
  return {
    ...actual,
    getDataSource: () => ({
      createOrder: mockCreateOrder,
    }),
  };
});

// eslint-disable-next-line import/first
import Checkout from '../../../app/checkout';

const completedOrder: Order = {
  id: 'order-auto-print-1',
  number: 'POS-2001',
  createdAt: '2026-12-22T10:00:00.000Z',
  source: 'pos',
  staffName: 'Manager',
  customerId: null,
  customerName: null,
  note: null,
  items: [
    {
      productId: 'prod-1',
      variantId: null,
      name: 'Coffee',
      variantLabel: null,
      sku: 'CF-1',
      unitPriceCents: 1000,
      qty: 1,
      lineDiscountCents: 0,
      deliveryMethod: 'in_store',
    },
  ],
  itemCount: 1,
  subtotalCents: 1000,
  discountCents: 0,
  taxCents: 0,
  totalCents: 1000,
  payments: [{ method: 'cash', label: 'Cash', amountCents: 1000, ref: null }],
  status: 'completed',
  refundedCents: 0,
};

describe('checkout auto-print error surfacing', () => {
  beforeEach(() => {
    mockCreateOrder.mockReset();
    mockCreateOrder.mockResolvedValue(completedOrder);
    jest.spyOn(PrinterManager, 'openDrawerSilently').mockResolvedValue(undefined);
    useAuth.setState({
      currentStaff: { id: 'staff-1', name: 'Manager', role: 'manager', pin: null },
      locked: false,
    });
    useShift.setState({ open: true });
    useSettings.setState({
      dataSource: 'tradingweb',
      currency: 'USD',
      taxRateBps: 0,
      promoRules: [],
      autoPrintReceipt: true,
      paymentMethods: [{ method: 'cash', label: 'Cash', enabled: true }],
    });
    useCart.setState({
      lines: [
        {
          key: 'prod-1',
          productId: 'prod-1',
          variantId: null,
          name: 'Coffee',
          variantLabel: null,
          sku: 'CF-1',
          unitPriceCents: 1000,
          qty: 1,
          custom: false,
        },
      ],
      discount: null,
      exchange: null,
      customer: null,
      note: '',
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('surfaces a non-blocking cashier warning when auto-print fails and clears it on manual retry', async () => {
    const printSpy = jest
      .spyOn(PrinterManager, 'printDoc')
      .mockRejectedValueOnce(new Error('Bluetooth printer offline'))
      .mockResolvedValueOnce(undefined);

    const view = await render(
      <I18nProvider initialLocale="en">
        <Checkout />
      </I18nProvider>,
    );

    await act(async () => {
      fireEvent.press(view.getByLabelText('Cash'));
    });
    const confirmBtn = await waitFor(() => view.getByText('确认收款'));
    await act(async () => {
      fireEvent.press(confirmBtn);
    });
    const completeBtn = await waitFor(() => view.getByText('完成交易'));
    await act(async () => {
      fireEvent.press(completeBtn);
    });

    await waitFor(() => {
      expect(view.getByText('单号 POS-2001').props.children).toEqual(['单号 ', 'POS-2001']);
      expect(printSpy).toHaveBeenCalledTimes(1);
    });

    await waitFor(() => {
      const warning = view.getByTestId('auto-print-warning');
      expect(String(warning.props.children)).toContain('Bluetooth printer offline');
    });

    await act(async () => {
      fireEvent.press(view.getByText('🖨 打印小票'));
    });

    await waitFor(() => {
      expect(printSpy).toHaveBeenCalledTimes(2);
      expect(view.queryByTestId('auto-print-warning')).toBeNull();
    });
  });
});
