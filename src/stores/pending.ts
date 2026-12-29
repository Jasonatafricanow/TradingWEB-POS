import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { ApiError, getDataSource } from '@/api';
import type { CreateOrderInput, PendingOrderSourceScope } from '@/api/types';
import { hmacPendingOrder, syncErrorSnapshot, syncPendingOrder } from '@/services/sync';
import { getSyncHmacKey } from '@/services/syncIntegrityKey';
import { normalizePendingOrderSourceScope, type PendingOrderSourceScopeInput } from '@/services/sourceIdentity';
import { useSettings } from '@/stores/settings';

/**
 * blocked: integrity check failed, source scope mismatched, or the account must sign in again.
 * needs_reconcile: the server refused this already-completed sale. Never auto-dropped or auto-retried.
 * A person retries it (e.g. after a server upgrade); a price-change refusal cannot clear by retry
 * because the request is frozen, so the sale is entered in the back office and then deleted with
 * manager approval.
 */
export type PendingStatus = 'pending' | 'syncing' | 'blocked' | 'needs_reconcile' | 'synced';

export interface SyncErrorSnapshot {
  message: string;
  status: number;
  code: string;
  retryable: boolean;
  occurredAt: string;
}

export interface PendingOrder {
  id: string;
  idempotencyKey: string;
  requestHash: string;
  /** Immutable origin scope captured at offline sale time and covered by the keyed HMAC. */
  sourceScope: Readonly<PendingOrderSourceScope> | null;
  /** True when migrated from pre-v4 storage before keyed HMAC v2 + sourceScope existed. */
  legacyPreV4?: boolean;
  request: Readonly<CreateOrderInput>;
  status: PendingStatus;
  createdAt: string;
  firstError: SyncErrorSnapshot;
  lastError: SyncErrorSnapshot;
  attempts: number;
  lastAttemptAt: string | null;
  serverOrderId: string | null;
}

interface PendingState {
  items: PendingOrder[];
  syncing: boolean;
  add: (
    input: CreateOrderInput,
    error: ApiError,
    requestedScope?: PendingOrderSourceScopeInput | null,
  ) => Promise<PendingOrder>;
  remove: (id: string) => boolean;
  resumeAfterReauthentication: (id: string) => boolean;
  syncOne: (id: string) => Promise<{ ok: number; fail: number }>;
  syncAll: () => Promise<{ ok: number; fail: number }>;
}

const stringifyId = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function immutableRequest(input: CreateOrderInput): Readonly<CreateOrderInput> {
  const copy = JSON.parse(JSON.stringify(input)) as CreateOrderInput;
  const freeze = (value: unknown): unknown => {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  };
  return freeze(copy) as Readonly<CreateOrderInput>;
}

function normalizeLegacyRequest(raw: unknown, fallbackClientRef: string): Readonly<CreateOrderInput> {
  const request = { ...((raw ?? {}) as CreateOrderInput) };
  request.clientRef = request.clientRef || fallbackClientRef;
  request.staffId = stringifyId(request.staffId) ?? '';
  request.customerId = stringifyId(request.customerId);
  request.items = (request.items ?? []).map((line) => ({
    ...line,
    productId: stringifyId(line.productId) ?? '',
    variantId: stringifyId(line.variantId),
  }));
  return immutableRequest(request);
}

function legacyErrorSnapshot(raw: unknown, createdAt: string): SyncErrorSnapshot {
  if (raw && typeof raw === 'object' && 'message' in raw && 'status' in raw) {
    return raw as SyncErrorSnapshot;
  }
  return {
    message: typeof raw === 'string' ? raw : 'Legacy pending sync failure',
    status: 0,
    code: 'LEGACY_PENDING_ERROR',
    retryable: true,
    occurredAt: createdAt,
  };
}

export function migratePendingState(persisted: unknown, version: number): PendingState {
  const state = { ...((persisted ?? {}) as Record<string, unknown>) };
  if (version < 2 && Array.isArray(state.items)) {
    state.items = state.items.map((raw) => {
      const legacy = raw as Record<string, unknown>;
      const createdAt = typeof legacy.createdAt === 'string' ? legacy.createdAt : new Date().toISOString();
      const id = typeof legacy.id === 'string' ? legacy.id : `pending-${createdAt}`;
      const request = normalizeLegacyRequest(legacy.request ?? legacy.input, id);
      const idempotencyKey = typeof legacy.idempotencyKey === 'string'
        ? legacy.idempotencyKey
        : request.clientRef || id;
      const firstError = legacyErrorSnapshot(legacy.firstError ?? legacy.lastError, createdAt);
      return {
        id,
        idempotencyKey,
        requestHash: typeof legacy.requestHash === 'string' ? legacy.requestHash : '',
        sourceScope: normalizePendingOrderSourceScope(
          legacy.sourceScope as PendingOrderSourceScopeInput | null | undefined,
        ),
        request,
        status: legacy.status === 'blocked' || legacy.status === 'synced' || legacy.status === 'syncing'
          ? legacy.status
          : 'pending',
        createdAt,
        firstError,
        lastError: legacyErrorSnapshot(legacy.lastError ?? firstError, createdAt),
        attempts: typeof legacy.attempts === 'number' ? legacy.attempts : 0,
        lastAttemptAt: typeof legacy.lastAttemptAt === 'string' ? legacy.lastAttemptAt : null,
        serverOrderId: stringifyId(legacy.serverOrderId),
      } satisfies PendingOrder;
    });
  }
  if (version < 3 && Array.isArray(state.items)) {
    // v3: what v2 parked as `blocked` is re-sorted. Oversold sales go back to `pending`, so the next
    // sync replays them as offline facts without anyone pressing Retry. Against an old server they are
    // refused once and land in needs_reconcile, which sync-all skips: ship the server first (TradingWEB
    // ADR-0001, Rollout). OPERATOR_MISMATCH goes back to `pending` too: v3 waits for that cashier instead
    // of parking the sale. Other business refusals become needs_reconcile. Only 401 and integrity
    // failures stay blocked.
    state.items = (state.items as PendingOrder[]).map((item) => {
      if (item.status !== 'blocked' || !isReconcilable(item.lastError)) return item;
      const code = item.lastError?.code;
      const status = code === 'INSUFFICIENT_INVENTORY' || code === 'OPERATOR_MISMATCH' ? 'pending' : 'needs_reconcile';
      return { ...item, status };
    });
  }
  if (version < 4 && Array.isArray(state.items)) {
    state.items = (state.items as PendingOrder[]).map((item) => {
      const sourceScope = normalizePendingOrderSourceScope(item.sourceScope);
      const isIntegrityOrScopeBlock =
        item.lastError?.code === 'PENDING_REQUEST_INTEGRITY'
        || item.lastError?.code === 'PENDING_SCOPE_MISMATCH';
      return {
        ...item,
        sourceScope,
        ...(!sourceScope && !isIntegrityOrScopeBlock ? { legacyPreV4: true } : {}),
      };
    });
  }
  return state as unknown as PendingState;
}

function isReconcilable(error: SyncErrorSnapshot | undefined): boolean {
  // Everything v2 parked as blocked except the cases that are still blocked by design.
  return !!error
    && error.status !== 401
    && error.code !== 'PENDING_REQUEST_INTEGRITY'
    && error.code !== 'PENDING_SCOPE_MISMATCH';
}

let seq = 0;

export const usePending = create<PendingState>()(
  persist(
    (set, get) => ({
      items: [],
      syncing: false,

      add: async (input, error, requestedScope) => {
        if (!input.clientRef) throw new Error('Pending orders require a checkout idempotency key.');
        const settings = useSettings.getState();
        const sourceScope = normalizePendingOrderSourceScope(requestedScope ?? {
          serverUrl: settings.serverUrl,
          storeId: settings.storeId,
          pricingVersion: settings.pricingVersion,
        });
        if (!sourceScope) {
          throw new ApiError(
            'Pending orders require an authenticated store scope (serverUrl, storeId, pricingVersion).',
            0,
            undefined,
            'PENDING_SCOPE_REQUIRED',
            false,
          );
        }
        const key = await getSyncHmacKey();
        if (!key) {
          throw new ApiError(
            'Unable to initialize secure offline queue integrity key.',
            0,
            undefined,
            'PENDING_INTEGRITY_KEY_UNAVAILABLE',
            false,
          );
        }
        seq += 1;
        const createdAt = new Date().toISOString();
        const request = immutableRequest(input);
        const requestHash = await hmacPendingOrder({
          idempotencyKey: input.clientRef,
          createdAt,
          sourceScope,
          request,
        }, key);
        const errorSnapshot = syncErrorSnapshot(error);
        const item: PendingOrder = {
          id: `pending-${Date.now()}-${seq}`,
          idempotencyKey: input.clientRef,
          requestHash,
          sourceScope,
          request,
          status: 'pending',
          createdAt,
          firstError: errorSnapshot,
          lastError: errorSnapshot,
          attempts: 0,
          lastAttemptAt: null,
          serverOrderId: null,
        };
        set((state) => ({ items: [item, ...state.items] }));
        return item;
      },

      remove: (id) => {
        const current = get().items.find((item) => item.id === id);
        if (!current || get().syncing || current.status === 'syncing') return false;
        set((state) => ({ items: state.items.filter((item) => item.id !== id) }));
        return true;
      },

      resumeAfterReauthentication: (id) => {
        let resumed = false;
        set((state) => ({
          items: state.items.map((item) => {
            if (item.id !== id || item.status !== 'blocked' || item.lastError.status !== 401) return item;
            resumed = true;
            return { ...item, status: 'pending' };
          }),
        }));
        return resumed;
      },

      syncOne: async (id) => {
        if (get().syncing) return { ok: 0, fail: 0 };
        const item = get().items.find((current) => current.id === id);
        // needs_reconcile is retried only from here (a person pressed retry), never by syncAll.
        // Pre-v4 legacy unscoped sales cannot be re-signed automatically and require back-office reconciliation.
        if (
          !item
          || item.status === 'blocked'
          || item.status === 'synced'
          || (item.status === 'needs_reconcile' && item.legacyPreV4)
        ) {
          return { ok: 0, fail: 0 };
        }

        set({ syncing: true });
        try {
          const queued = item.status === 'syncing' || item.status === 'needs_reconcile'
            ? { ...item, status: 'pending' as const }
            : item;
          set((state) => ({
            items: state.items.map((current) => current.id === id ? { ...current, status: 'syncing' } : current),
          }));
          const result = await syncPendingOrder(queued, getDataSource(), get().items.length);
          if (result.status === 'synced') {
            set((state) => ({ items: state.items.filter((current) => current.id !== id) }));
            return { ok: 1, fail: 0 };
          }
          set((state) => ({
            items: state.items.map((current) => current.id === id ? result : current),
          }));
          return { ok: 0, fail: 1 };
        } finally {
          set({ syncing: false });
        }
      },

      syncAll: async () => {
        if (get().syncing) return { ok: 0, fail: 0 };
        set({ syncing: true });
        let ok = 0;
        let fail = 0;
        try {
          for (const item of [...get().items]) {
            if (item.status === 'blocked' || item.status === 'needs_reconcile' || item.status === 'synced') continue;
            const queued = item.status === 'syncing' ? { ...item, status: 'pending' as const } : item;
            set((state) => ({
              items: state.items.map((current) => current.id === item.id ? { ...current, status: 'syncing' } : current),
            }));
            const result = await syncPendingOrder(queued, getDataSource(), get().items.length);
            if (result.status === 'synced') {
              set((state) => ({ items: state.items.filter((current) => current.id !== item.id) }));
              ok += 1;
            } else {
              set((state) => ({
                items: state.items.map((current) => current.id === item.id ? result : current),
              }));
              fail += 1;
            }
          }
        } finally {
          set({ syncing: false });
        }
        return { ok, fail };
      },
    }),
    {
      name: 'twpos-pending',
      storage: createJSONStorage(() => AsyncStorage),
      version: 4,
      migrate: migratePendingState,
      partialize: (state) => ({ items: state.items }) as unknown as PendingState,
    }
  )
);
