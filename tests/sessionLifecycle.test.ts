import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InvalidTableScreen } from '../src/components/InvalidTableScreen.tsx';
import { SessionClosingOverlay } from '../src/components/live/SessionClosingOverlay.tsx';
import {
  checkActiveSessionClosure,
  classifyExplicitSessionClosedError,
  clearDeviceQrTrace,
  clearEndedSessionMarker,
  connectTableSession,
  createCameraScanSignal,
  getDeviceQrTraceKey,
  getEndedSessionMarkerKey,
  IDENTITY_CHANGED_USER_MESSAGE,
  isExplicitTableClosedError,
  isSessionStatusClosed,
  isValidFreshQrScanSignal,
  loadDeviceQrTrace,
  loadEndedSessionMarker,
  mapRpcSessionResponse,
  markSessionEnded,
  RESTORE_UNCONFIRMED_USER_MESSAGE,
  saveDeviceQrTrace,
  SESSION_EXIT_COUNTDOWN_MS,
  TABLE_CLOSED_USER_MESSAGE,
  type ConnectSessionDependencies,
  type FreshQrScanSignal,
  type SessionStorageLike,
} from '../src/services/sessionService.ts';
import { classifyRealtimeSessionEvent } from '../src/services/realtimeService.ts';
import {
  classifySharedInvoiceClosure,
  extractRpcErrorFromUnknown,
  fetchSharedInvoice,
  mapSharedInvoiceResponse,
  RpcCallError,
} from '../src/services/orderRpcService.ts';
import {
  createForcedExitCoordinator,
  getExitCountdownSnapshot,
  getForcedRedirectReason,
  getSessionClosingSubtitle,
  processMenuRefreshDecision,
  QREZA_HOME_PATH,
  SESSION_CLOSING_TITLE,
  SESSION_ENDED_REDIRECT_MESSAGE,
} from '../src/utils/sessionExit.ts';
import { resolveQrFromLocation } from '../src/utils/tableResolver.ts';
import {
  createInitialLifecycleFreezeState,
  createLifecycleMonitor,
  createSessionEpochController,
  fetchCustomerSessionLifecycle,
  LIFECYCLE_INVOICE_MISSING_USER_MESSAGE,
  LIFECYCLE_POLL_INTERVAL_MS,
  LIFECYCLE_VERIFYING_USER_MESSAGE,
  parseCustomerSessionLifecycleResponse,
  resolveLifecycleFreezeUpdate,
  type CustomerSessionLifecycleResult,
  type LifecycleCheckReason,
} from '../src/services/sessionLifecycleService.ts';

function createMemoryStorage(): SessionStorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function makeBaseDeps(
  overrides: Partial<ConnectSessionDependencies>
): ConnectSessionDependencies {
  return {
    ensureAuth: async () => ({ authUid: 'anon-uid-1' }),
    syncRealtime: async () => undefined,
    rpc: async () => ({ data: null, error: null }),
    storage: createMemoryStorage(),
    ...overrides,
  };
}

describe('isExplicitTableClosedError — رفض التصنيف الخاطئ للكلمات العامة', () => {
  it('1. "Anonymous sign-ins are disabled" لا يعني أن الطاولة مغلقة', () => {
    assert.equal(
      isExplicitTableClosedError({ message: 'Anonymous sign-ins are disabled' }),
      false
    );
  });

  it('2. "connection closed" لا يعني أن الطاولة مغلقة', () => {
    assert.equal(
      isExplicitTableClosedError({ message: 'connection closed' }),
      false
    );
    assert.equal(
      isExplicitTableClosedError({ message: 'WebSocket connection closed unexpectedly' }),
      false
    );
  });

  it('3. "card inactive" لا يعني أن الطاولة مغلقة', () => {
    assert.equal(
      isExplicitTableClosedError({ message: 'card inactive' }),
      false
    );
  });

  it('4. "menu item archived" لا يعني أن الطاولة مغلقة', () => {
    assert.equal(
      isExplicitTableClosedError({ message: 'menu item archived' }),
      false
    );
  });

  it('5. "token ended" لا يعني أن الطاولة مغلقة', () => {
    assert.equal(
      isExplicitTableClosedError({ message: 'token ended' }),
      false
    );
  });

  it('6. الاستجابات والأكواد الصريحة لإغلاق الطاولة إداريًا تُصنف كإغلاق طاولة', () => {
    assert.equal(
      isExplicitTableClosedError({ code: 'TABLE_CLOSED', message: 'Denied' }),
      true
    );
    assert.equal(
      isExplicitTableClosedError({ code: 'P0001', message: 'Table is closed' }),
      true
    );
    assert.equal(
      isExplicitTableClosedError({ code: 'P0001', message: 'table_service_status = closed' }),
      true
    );
    assert.equal(
      isExplicitTableClosedError({ code: 'P0001', message: 'الطاولة مغلقة إداريًا' }),
      true
    );
    assert.equal(
      isExplicitTableClosedError({
        code: 'P0001',
        message: 'Access denied',
        details: JSON.stringify({ table_service_status: 'closed' }),
      }),
      true
    );
  });
});

describe('connectTableSession — تتبع Auth وrestore وjoin وعدم إنشاء جلسة محلية بديلة', () => {
  it('1. فشل ensureAnonymousAuth برسالة "Anonymous sign-ins are disabled" يُصنف auth وليس table_closed', async () => {
    const storage = createMemoryStorage();
    const result = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => {
          throw new Error('Anonymous sign-ins are disabled');
        },
      }),
    });

    assert.equal(result.isClosed, false);
    assert.equal(result.errorKind, 'auth');
    assert.equal(result.session, null);
    assert.notEqual(result.error, TABLE_CLOSED_USER_MESSAGE);
    assert.equal(result.diagnostic?.stage, 'auth');
    assert.equal(result.diagnostic?.rawMessage, 'Anonymous sign-ins are disabled');
    assert.equal(loadEndedSessionMarker('qr_tok_5', 'anon-uid-1', storage), null);
  });

  it('2-5. أخطاء RPC العامة ("connection closed", "card inactive", "menu item archived", "token ended") لا تُصنف كإغلاق طاولة ولا تنشئ علامة انتهاء', async () => {
    const nonClosedMessages = [
      'connection closed',
      'card inactive',
      'menu item archived',
      'token ended',
    ];

    for (const msg of nonClosedMessages) {
      const storage = createMemoryStorage();
      const result = await connectTableSession('qr_tok_5', {
        deps: makeBaseDeps({
          storage,
          rpc: async () => ({
            data: null,
            error: { code: 'P0001', message: msg },
          }),
        }),
      });

      assert.equal(result.isClosed, false, `Expected isClosed=false for "${msg}"`);
      assert.equal(result.errorKind, 'rpc_error', `Expected rpc_error for "${msg}"`);
      assert.equal(result.session, null, `No local fallback session allowed for "${msg}"`);
      assert.notEqual(result.error, TABLE_CLOSED_USER_MESSAGE);
      assert.equal(result.diagnostic?.rawMessage, msg);
      assert.equal(loadEndedSessionMarker('qr_tok_5', 'anon-uid-1', storage), null);
    }
  });

  it('6. خطأ RPC صريح بإغلاق الطاولة إداريًا يُصنف table_closed ومنفصل عن انتهاء الجلسة', async () => {
    const storage = createMemoryStorage();
    const result = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        storage,
        rpc: async () => ({
          data: null,
          error: { code: 'TABLE_CLOSED', message: 'Table is closed' },
        }),
      }),
    });

    assert.equal(result.isClosed, true);
    assert.equal(result.errorKind, 'table_closed');
    assert.equal(result.error, TABLE_CLOSED_USER_MESSAGE);
    assert.equal(result.session, null);
    assert.equal(loadEndedSessionMarker('qr_tok_5', 'anon-uid-1', storage), null);
  });

  it('استجابة RPC متداخلة تفصل tableServiceStatus عن sessionStatus وعن invoiceStatus وتطبّع الأحرف', () => {
    const mapped = mapRpcSessionResponse(
      {
        status: 'CLOSED',
        restaurant_id: 'rest-1',
        table: { id: 'table-5', number: '5', service_status: 'Open' },
        session: { id: 'sess-5', session_status: 'OPEN' },
        invoice: { id: 'inv-5', status: 'CLOSED' },
      },
      'anon-uid-1',
      'qr_tok_5'
    );

    assert.ok(mapped);
    assert.equal(mapped.tableServiceStatus, 'open');
    assert.equal(mapped.sessionStatus, 'open');
    assert.equal(mapped.invoiceStatus, 'closed');
    assert.equal(mapped.status, 'open');
  });

  it('join يُرجع جلسة مغلقة بينما الطاولة مفتوحة إداريًا -> session_closed ويحفظ علامة انتهاء', async () => {
    const storage = createMemoryStorage();
    const result = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        storage,
        rpc: async () => ({
          data: {
            restaurant_id: 'rest-1',
            table: { id: 'table-5', number: '5', service_status: 'OPEN' },
            session: { id: 'sess-5', status: 'CLOSED' },
            invoice: { id: 'inv-5', status: 'CLOSED' },
          },
          error: null,
        }),
      }),
    });

    assert.equal(result.isClosed, false);
    assert.equal(result.errorKind, 'session_closed');
    assert.equal(result.session, null);
    assert.notEqual(result.error, TABLE_CLOSED_USER_MESSAGE);
    assert.equal(
      loadEndedSessionMarker('qr_tok_5', 'anon-uid-1', storage)?.reason,
      'session_closed'
    );
  });

  it('join يُرجع table.service_status = closed -> table_closed صريح دون علامة انتهاء جلسة', async () => {
    const storage = createMemoryStorage();
    const result = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        storage,
        rpc: async () => ({
          data: {
            restaurant_id: 'rest-1',
            table: { id: 'table-5', number: '5', service_status: 'CLOSED' },
            session: { id: 'sess-5', status: 'OPEN' },
          },
          error: null,
        }),
      }),
    });

    assert.equal(result.isClosed, true);
    assert.equal(result.errorKind, 'table_closed');
    assert.equal(result.error, TABLE_CLOSED_USER_MESSAGE);
    assert.equal(result.session, null);
    assert.equal(loadEndedSessionMarker('qr_tok_5', 'anon-uid-1', storage), null);
  });

  it('فشل الشبكة أو استجابة ناقصة أو تعذر syncRealtime لا ينشئ جلسة محلية بديلة ولا ينشئ علامة انتهاء', async () => {
    const storage = createMemoryStorage();
    const networkFailure = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        storage,
        rpc: async () => {
          throw new Error('fetch failed: connection closed');
        },
      }),
    });
    assert.equal(networkFailure.session, null);
    assert.equal(networkFailure.isClosed, false);
    assert.equal(networkFailure.errorKind, 'network');
    assert.notEqual(networkFailure.error, TABLE_CLOSED_USER_MESSAGE);
    assert.equal(loadEndedSessionMarker('qr_tok_5', 'anon-uid-1', storage), null);

    const incompleteResponse = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        storage,
        rpc: async () => ({ data: { ok: true }, error: null }),
      }),
    });
    assert.equal(incompleteResponse.session, null);
    assert.equal(incompleteResponse.isClosed, false);
    assert.equal(incompleteResponse.errorKind, 'invalid_response');
    assert.equal(loadEndedSessionMarker('qr_tok_5', 'anon-uid-1', storage), null);

    const realtimeWarnButJoinOk = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        storage,
        syncRealtime: async () => {
          throw new Error('Realtime channel disabled');
        },
        rpc: async () => ({
          data: {
            restaurant_id: 'rest-1',
            table: { id: 'table-5', number: '5', service_status: 'open' },
            session: { id: 'sess-ok', status: 'open' },
          },
          error: null,
        }),
      }),
    });
    assert.equal(realtimeWarnButJoinOk.isClosed, false);
    assert.equal(realtimeWarnButJoinOk.session?.sessionId, 'sess-ok');
  });

  it('تنقية التشخيص تحذف أي رموز Bearer أو JWT قبل إعادتها', async () => {
    const result = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        rpc: async () => ({
          data: null,
          error: {
            code: '42501',
            message: 'Denied Bearer secret_tok_123 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
          },
        }),
      }),
    });

    assert.equal(result.isClosed, false);
    assert.ok(result.diagnostic?.rawMessage?.includes('[REDACTED]'));
    assert.ok(result.diagnostic?.rawMessage?.includes('[JWT_REDACTED]'));
    assert.ok(!result.diagnostic?.rawMessage?.includes('secret_tok_123'));
  });
});

describe('منع إنشاء جلسة جديدة تلقائيًا بعد إغلاق الكاشير', () => {
  it('1. استعادة جلسة مفتوحة تنجح عبر restore_session_customer_v1 دون استدعاء join', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_open_5';
    storage.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`,
      JSON.stringify({ sessionId: 'sess-open', qrPayload, authUid: 'anon-uid-1' })
    );

    const calls: string[] = [];
    const result = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          return {
            data: {
              restaurant_id: 'rest-1',
              table: { id: 't5', number: '5', service_status: 'open' },
              session: { id: 'sess-open', status: 'open' },
              invoice: { id: 'inv-open', status: 'open' },
            },
            error: null,
          };
        },
      }),
    });

    assert.deepEqual(calls, ['restore_session_customer_v1']);
    assert.equal(result.session?.sessionId, 'sess-open');
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
  });

  it('2-4. الجلسة المغلقة في restore تمنع join_or_create، وRefresh وRetry لا يتجاوزان علامة الانتهاء', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_closed_5';
    const hintKey = `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`;
    storage.setItem(
      hintKey,
      JSON.stringify({ sessionId: 'sess-old', qrPayload, authUid: 'anon-uid-1' })
    );

    const calls: string[] = [];
    const rpc: ConnectSessionDependencies['rpc'] = async (fn) => {
      calls.push(fn);
      if (fn === 'restore_session_customer_v1') {
        return {
          data: {
            restaurant_id: 'rest-1',
            table: { id: 't5', number: '5', service_status: 'OPEN' },
            session: { id: 'sess-old', status: 'CLOSED' },
            invoice: { id: 'inv-old', status: 'CLOSED' },
          },
          error: null,
        };
      }
      throw new Error(`join_or_create_table_session_v1 should NOT be called, got: ${fn}`);
    };

    // المحاولة الأولى (اكتشاف الإغلاق من restore)
    const first = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({ storage, rpc }),
    });
    assert.equal(first.session, null);
    assert.equal(first.isClosed, false);
    assert.equal(first.errorKind, 'session_closed');
    assert.deepEqual(calls, ['restore_session_customer_v1']);
    assert.equal(
      loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage)?.reason,
      'session_closed'
    );

    // Refresh بعد الإغلاق (بدون freshScanSignal)
    calls.length = 0;
    const afterRefresh = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({ storage, rpc }),
    });
    assert.equal(afterRefresh.session, null);
    assert.equal(afterRefresh.errorKind, 'session_closed');
    assert.deepEqual(calls, []);
    assert.ok(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage));

    // Retry بعد الإغلاق (بدون freshScanSignal أو بإشارة غير مطابقة)
    calls.length = 0;
    const forgedSignal = {
      token: qrPayload,
      source: 'url_param',
      nonce: 99,
    } as unknown as FreshQrScanSignal;
    assert.equal(isValidFreshQrScanSignal(forgedSignal, qrPayload), false);

    const afterRetry = await connectTableSession(qrPayload, {
      freshScanSignal: forgedSignal,
      deps: makeBaseDeps({ storage, rpc }),
    });
    assert.equal(afterRetry.session, null);
    assert.equal(afterRetry.errorKind, 'session_closed');
    assert.deepEqual(calls, []);
    assert.ok(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage));
  });

  it('5. مسح QR جديد بالكاميرا يتجاوز علامة الانتهاء وينشئ جلسة جديدة إذا كانت الطاولة مفتوحة', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_rescan_5';
    markSessionEnded(qrPayload, 'anon-uid-1', 'session_closed', storage);

    const calls: string[] = [];
    const scanSignal = createCameraScanSignal(qrPayload);
    const result = await connectTableSession(qrPayload, {
      freshScanSignal: scanSignal,
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          return {
            data: {
              restaurant_id: 'rest-1',
              table: { id: 't5', number: '5', service_status: 'OPEN' },
              session: { id: 'sess-new', status: 'OPEN' },
              invoice: { id: 'inv-new', status: 'OPEN' },
            },
            error: null,
          };
        },
      }),
    });

    assert.deepEqual(calls, ['join_or_create_table_session_v1']);
    assert.equal(result.session?.sessionId, 'sess-new');
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
  });

  it('6. المسح الجديد ينضم للجلسة المفتوحة الموجودة على الخادم بدل إنشاء جلسة أخرى', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_join_existing_5';
    markSessionEnded(qrPayload, 'anon-uid-1', 'invoice_closed', storage);

    const scanSignal = createCameraScanSignal(qrPayload);
    const calls: string[] = [];
    const result = await connectTableSession(qrPayload, {
      freshScanSignal: scanSignal,
      deps: makeBaseDeps({
        storage,
        rpc: async (fn, args) => {
          calls.push(`${fn}:${String(args.p_qr_payload)}`);
          return {
            data: {
              restaurant_id: 'rest-1',
              table: { id: 't5', number: '5', service_status: 'open' },
              session: { id: 'sess-existing-open', status: 'open' },
              invoice: { id: 'inv-existing-open', status: 'open' },
            },
            error: null,
          };
        },
      }),
    });

    assert.deepEqual(calls, ['join_or_create_table_session_v1:qr_join_existing_5']);
    assert.equal(result.session?.sessionId, 'sess-existing-open');
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
  });

  it('7. عزل علامات الانتهاء بين رموز QR المختلفة', async () => {
    const storage = createMemoryStorage();
    markSessionEnded('qr_table_5', 'anon-uid-1', 'session_closed', storage);

    assert.notEqual(
      getEndedSessionMarkerKey('qr_table_5', 'anon-uid-1'),
      getEndedSessionMarkerKey('qr_table_6', 'anon-uid-1')
    );

    const calls: string[] = [];
    const table6Result = await connectTableSession('qr_table_6', {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          return {
            data: {
              restaurant_id: 'rest-1',
              table: { id: 't6', number: '6', service_status: 'open' },
              session: { id: 'sess-6', status: 'open' },
            },
            error: null,
          };
        },
      }),
    });

    assert.deepEqual(calls, ['join_or_create_table_session_v1']);
    assert.equal(table6Result.session?.sessionId, 'sess-6');
    assert.ok(loadEndedSessionMarker('qr_table_5', 'anon-uid-1', storage));
  });

  it('8. تغيّر authUid على نفس الجهاز مع وجود أثر سابق يُمنع تلقائيًا (identity_changed)، بينما الجهاز المختلف أو المسح الجديد ينجحان', async () => {
    const storage = createMemoryStorage();
    markSessionEnded('qr_table_5', 'uid-user-A', 'session_closed', storage);

    assert.notEqual(
      getEndedSessionMarkerKey('qr_table_5', 'uid-user-A'),
      getEndedSessionMarkerKey('qr_table_5', 'uid-user-B')
    );

    // نفس الجهاز مع authUid جديد وبدون مسح QR بالكاميرا -> Fail Closed (identity_changed)
    const blockedCalls: string[] = [];
    const blockedSameDevice = await connectTableSession('qr_table_5', {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-user-B' }),
        rpc: async (fn) => {
          blockedCalls.push(fn);
          throw new Error(`Should not call RPC: ${fn}`);
        },
      }),
    });

    assert.equal(blockedSameDevice.session, null);
    assert.equal(blockedSameDevice.isClosed, false);
    assert.equal(blockedSameDevice.errorKind, 'identity_changed');
    assert.equal(blockedSameDevice.error, IDENTITY_CHANGED_USER_MESSAGE);
    assert.deepEqual(blockedCalls, []);
    assert.ok(loadEndedSessionMarker('qr_table_5', 'uid-user-A', storage));
    assert.equal(loadEndedSessionMarker('qr_table_5', 'uid-user-B', storage), null);

    // جهاز مختلف (storage مستقل) ينضم للجلسة المفتوحة بشكل طبيعي
    const otherDeviceStorage = createMemoryStorage();
    const otherDeviceResult = await connectTableSession('qr_table_5', {
      deps: makeBaseDeps({
        storage: otherDeviceStorage,
        ensureAuth: async () => ({ authUid: 'uid-user-B' }),
        rpc: async () => ({
          data: {
            restaurant_id: 'rest-1',
            table: { id: 't5', number: '5', service_status: 'open' },
            session: { id: 'sess-for-B', status: 'open' },
          },
          error: null,
        }),
      }),
    });

    assert.equal(otherDeviceResult.session?.sessionId, 'sess-for-B');

    // مسح QR فعلي بالكاميرا على نفس الجهاز يتجاوز القيد مع إبقاء علامة uid-user-A معزولة
    const scanSignal = createCameraScanSignal('qr_table_5');
    const scannedResult = await connectTableSession('qr_table_5', {
      freshScanSignal: scanSignal,
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-user-B' }),
        rpc: async () => ({
          data: {
            restaurant_id: 'rest-1',
            table: { id: 't5', number: '5', service_status: 'open' },
            session: { id: 'sess-for-B-scan', status: 'open' },
          },
          error: null,
        }),
      }),
    });

    assert.equal(scannedResult.session?.sessionId, 'sess-for-B-scan');
    assert.ok(loadEndedSessionMarker('qr_table_5', 'uid-user-A', storage));
    assert.equal(loadDeviceQrTrace('qr_table_5', storage)?.lastAuthUid, 'uid-user-B');
    assert.equal(loadDeviceQrTrace('qr_table_5', storage)?.state, 'active');
  });

  it('9. أخطاء الشبكة والمصادقة والصلاحيات أثناء restore لا تنشئ علامة انتهاء ولا تستدعي join', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_restore_err_5';
    storage.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`,
      JSON.stringify({ sessionId: 'sess-open', qrPayload, authUid: 'anon-uid-1' })
    );

    const calls: string[] = [];
    const rpcErr = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          return {
            data: null,
            error: { code: '42501', message: 'permission denied' },
          };
        },
      }),
    });
    assert.deepEqual(calls, ['restore_session_customer_v1']);
    assert.equal(rpcErr.errorKind, 'rpc_error');
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);

    calls.length = 0;
    const netErr = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          throw new Error('Network unreachable');
        },
      }),
    });
    assert.deepEqual(calls, ['restore_session_customer_v1']);
    assert.equal(netErr.errorKind, 'network');
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
  });

  it('10. إغلاق الطاولة إداريًا في restore منفصل عن انتهاء الجلسة ولا يكتب علامة انتهاء جلسة', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_admin_closed_5';
    storage.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`,
      JSON.stringify({ sessionId: 'sess-x', qrPayload, authUid: 'anon-uid-1' })
    );

    const result = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async () => ({
          data: {
            restaurant_id: 'rest-1',
            table: { id: 't5', number: '5', service_status: 'CLOSED' },
            session: { id: 'sess-x', status: 'OPEN' },
          },
          error: null,
        }),
      }),
    });

    assert.equal(result.isClosed, true);
    assert.equal(result.errorKind, 'table_closed');
    assert.equal(result.error, TABLE_CLOSED_USER_MESSAGE);
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
  });

  it('11. حدث Realtime لإغلاق الجلسة/الفاتورة يحفظ علامة الانتهاء ثم Refresh لا ينشئ جلسة جديدة', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_rt_closed_5';
    const authUid = 'anon-uid-1';

    const closeReason = classifyRealtimeSessionEvent({
      event: 'session_closed',
      payload: { session: { status: 'closed' } },
    });
    assert.equal(closeReason, 'session_closed');

    // محاكاة ما ينفذه LiveCustomerApp.handleSessionClosed عند وصول حدث Realtime
    markSessionEnded(qrPayload, authUid, 'session_closed', storage);

    const calls: string[] = [];
    const afterRefresh = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          return { data: null, error: null };
        },
      }),
    });

    assert.equal(afterRefresh.session, null);
    assert.equal(afterRefresh.errorKind, 'session_closed');
    assert.deepEqual(calls, []);

    // مسح العلامة صريحًا في الاختبار فقط للتحقق من helper
    clearEndedSessionMarker(qrPayload, authUid, storage);
    assert.equal(loadEndedSessionMarker(qrPayload, authUid, storage), null);
  });

  it('فشل مسح QR جديد بخطأ شبكة لا يمسح علامة الانتهاء القائمة', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_keep_marker_5';
    markSessionEnded(qrPayload, 'anon-uid-1', 'session_closed', storage);

    const scanSignal = createCameraScanSignal(qrPayload);
    const result = await connectTableSession(qrPayload, {
      freshScanSignal: scanSignal,
      deps: makeBaseDeps({
        storage,
        rpc: async () => {
          throw new Error('offline');
        },
      }),
    });

    assert.equal(result.session, null);
    assert.equal(result.errorKind, 'network');
    assert.ok(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage));
  });

  it('Fail Closed: restore يُرجع data: null مع error: null -> restore_unconfirmed دون join ودون علامة انتهاء', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_restore_null_5';
    const hintKey = `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`;
    storage.setItem(
      hintKey,
      JSON.stringify({ sessionId: 'sess-old', qrPayload, authUid: 'anon-uid-1' })
    );

    const calls: string[] = [];
    const result = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          if (fn === 'restore_session_customer_v1') {
            return { data: null, error: null };
          }
          throw new Error(`Unexpected RPC call: ${fn}`);
        },
      }),
    });

    assert.deepEqual(calls, ['restore_session_customer_v1']);
    assert.equal(result.session, null);
    assert.equal(result.isClosed, false);
    assert.equal(result.errorKind, 'restore_unconfirmed');
    assert.equal(result.error, RESTORE_UNCONFIRMED_USER_MESSAGE);
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
    assert.ok(storage.getItem(hintKey));
  });

  it('Fail Closed: restore يُرجع data: undefined مع error: null -> restore_unconfirmed دون join ودون علامة انتهاء', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_restore_undef_5';
    const hintKey = `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`;
    storage.setItem(
      hintKey,
      JSON.stringify({ sessionId: 'sess-old', qrPayload, authUid: 'anon-uid-1' })
    );

    const calls: string[] = [];
    const result = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          if (fn === 'restore_session_customer_v1') {
            return { data: undefined, error: null };
          }
          throw new Error(`Unexpected RPC call: ${fn}`);
        },
      }),
    });

    assert.deepEqual(calls, ['restore_session_customer_v1']);
    assert.equal(result.session, null);
    assert.equal(result.isClosed, false);
    assert.equal(result.errorKind, 'restore_unconfirmed');
    assert.equal(result.error, RESTORE_UNCONFIRMED_USER_MESSAGE);
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
    assert.ok(storage.getItem(hintKey));
  });

  it('Fail Closed: تغيّر authUid مع وجود session_hint فقط أو deviceTrace فقط يمنع join_or_create_table_session_v1', async () => {
    // 1) session_hint يعود لهوية قديمة
    const hintStorage = createMemoryStorage();
    const qr1 = 'qr_hint_uid_mismatch';
    hintStorage.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qr1)}`,
      JSON.stringify({ sessionId: 'sess-A', qrPayload: qr1, authUid: 'uid-A' })
    );

    const hintCalls: string[] = [];
    const res1 = await connectTableSession(qr1, {
      deps: makeBaseDeps({
        storage: hintStorage,
        ensureAuth: async () => ({ authUid: 'uid-B' }),
        rpc: async (fn) => {
          hintCalls.push(fn);
          throw new Error(`Unexpected RPC call: ${fn}`);
        },
      }),
    });

    assert.deepEqual(hintCalls, []);
    assert.equal(res1.session, null);
    assert.equal(res1.errorKind, 'identity_changed');
    assert.equal(loadEndedSessionMarker(qr1, 'uid-B', hintStorage), null);

    // 2) deviceTrace فقط يعود لهوية قديمة (بدون session_hint أو endedMarker)
    const traceStorage = createMemoryStorage();
    const qr2 = 'qr_trace_uid_mismatch';
    saveDeviceQrTrace(
      {
        qrPayload: qr2,
        lastAuthUid: 'uid-A',
        state: 'active',
        updatedAt: Date.now(),
      },
      traceStorage
    );

    const traceCalls: string[] = [];
    const res2 = await connectTableSession(qr2, {
      deps: makeBaseDeps({
        storage: traceStorage,
        ensureAuth: async () => ({ authUid: 'uid-B' }),
        rpc: async (fn) => {
          traceCalls.push(fn);
          throw new Error(`Unexpected RPC call: ${fn}`);
        },
      }),
    });

    assert.deepEqual(traceCalls, []);
    assert.equal(res2.session, null);
    assert.equal(res2.errorKind, 'identity_changed');
    assert.equal(loadEndedSessionMarker(qr2, 'uid-B', traceStorage), null);
  });

  it('Fail Closed: Retry لا يتجاوز حالتي restore_unconfirmed أو identity_changed', async () => {
    // restore_unconfirmed Retry
    const storage1 = createMemoryStorage();
    const qr1 = 'qr_retry_unconfirmed';
    storage1.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qr1)}`,
      JSON.stringify({ sessionId: 'sess-1', qrPayload: qr1, authUid: 'anon-uid-1' })
    );
    const calls1: string[] = [];
    const rpc1: ConnectSessionDependencies['rpc'] = async (fn) => {
      calls1.push(fn);
      if (fn === 'restore_session_customer_v1') {
        return { data: null, error: null };
      }
      throw new Error(`join must NOT be called on Retry: ${fn}`);
    };

    const first1 = await connectTableSession(qr1, {
      deps: makeBaseDeps({ storage: storage1, rpc: rpc1 }),
    });
    const retry1 = await connectTableSession(qr1, {
      deps: makeBaseDeps({ storage: storage1, rpc: rpc1 }),
    });

    assert.equal(first1.errorKind, 'restore_unconfirmed');
    assert.equal(retry1.errorKind, 'restore_unconfirmed');
    assert.deepEqual(calls1, ['restore_session_customer_v1', 'restore_session_customer_v1']);
    assert.equal(loadEndedSessionMarker(qr1, 'anon-uid-1', storage1), null);

    // identity_changed Retry
    const storage2 = createMemoryStorage();
    const qr2 = 'qr_retry_identity_changed';
    markSessionEnded(qr2, 'uid-A', 'session_closed', storage2);
    const calls2: string[] = [];
    const rpc2: ConnectSessionDependencies['rpc'] = async (fn) => {
      calls2.push(fn);
      throw new Error(`RPC must NOT be called on identity_changed Retry: ${fn}`);
    };

    const first2 = await connectTableSession(qr2, {
      deps: makeBaseDeps({
        storage: storage2,
        ensureAuth: async () => ({ authUid: 'uid-B' }),
        rpc: rpc2,
      }),
    });
    const retry2 = await connectTableSession(qr2, {
      deps: makeBaseDeps({
        storage: storage2,
        ensureAuth: async () => ({ authUid: 'uid-B' }),
        rpc: rpc2,
      }),
    });

    assert.equal(first2.errorKind, 'identity_changed');
    assert.equal(retry2.errorKind, 'identity_changed');
    assert.deepEqual(calls2, []);
  });

  it('عزل deviceQrTrace بين رموز QR المختلفة دون تخزين معرف جلسة أو فاتورة', () => {
    const storage = createMemoryStorage();
    assert.notEqual(getDeviceQrTraceKey('qr_A'), getDeviceQrTraceKey('qr_B'));

    markSessionEnded('qr_A', 'uid-1', 'invoice_closed', storage);
    const traceA = loadDeviceQrTrace('qr_A', storage);
    assert.ok(traceA);
    assert.equal(traceA.qrPayload, 'qr_A');
    assert.equal(traceA.lastAuthUid, 'uid-1');
    assert.equal(traceA.state, 'ended');
    assert.equal(traceA.endedReason, 'invoice_closed');
    assert.equal(loadDeviceQrTrace('qr_B', storage), null);

    const rawA = storage.getItem(getDeviceQrTraceKey('qr_A')) ?? '';
    assert.ok(!rawA.includes('sessionId'));
    assert.ok(!rawA.includes('invoiceId'));
    assert.ok(!rawA.includes('orders'));

    clearDeviceQrTrace('qr_A', storage);
    assert.equal(loadDeviceQrTrace('qr_A', storage), null);
  });

  it('Fail Closed: deviceTrace ended مع غياب endedMarker لنفس authUid يمنع join ويحفظ الأثر عبر Retry، والمسح الجديد يتجاوزه بعد نجاح الخادم فقط', async () => {
    const storage = createMemoryStorage();
    const qrSession = 'qr_trace_ended_no_marker';
    const qrInvoice = 'qr_trace_invoice_ended_no_marker';

    saveDeviceQrTrace(
      {
        qrPayload: qrSession,
        lastAuthUid: 'anon-uid-1',
        state: 'ended',
        endedReason: 'session_closed',
        updatedAt: Date.now(),
      },
      storage
    );
    saveDeviceQrTrace(
      {
        qrPayload: qrInvoice,
        lastAuthUid: 'anon-uid-1',
        state: 'ended',
        endedReason: 'invoice_closed',
        updatedAt: Date.now(),
      },
      storage
    );

    assert.equal(loadEndedSessionMarker(qrSession, 'anon-uid-1', storage), null);
    assert.equal(loadEndedSessionMarker(qrInvoice, 'anon-uid-1', storage), null);

    const calls: string[] = [];
    const blockedRpc: ConnectSessionDependencies['rpc'] = async (fn) => {
      calls.push(fn);
      throw new Error(`join_or_create must NOT be called: ${fn}`);
    };

    // Refresh وRetry لا يتجاوزان ولا يمسحان الأثر (session_closed)
    const first = await connectTableSession(qrSession, {
      deps: makeBaseDeps({ storage, rpc: blockedRpc }),
    });
    const retry = await connectTableSession(qrSession, {
      deps: makeBaseDeps({ storage, rpc: blockedRpc }),
    });
    assert.equal(first.session, null);
    assert.equal(first.errorKind, 'session_closed');
    assert.equal(retry.session, null);
    assert.equal(retry.errorKind, 'session_closed');
    assert.deepEqual(calls, []);
    assert.equal(loadDeviceQrTrace(qrSession, storage)?.state, 'ended');

    // invoice_closed بدون endedMarker
    const invRes = await connectTableSession(qrInvoice, {
      deps: makeBaseDeps({ storage, rpc: blockedRpc }),
    });
    assert.equal(invRes.session, null);
    assert.equal(invRes.errorKind, 'invoice_closed');
    assert.deepEqual(calls, []);
    assert.equal(loadDeviceQrTrace(qrInvoice, storage)?.state, 'ended');

    // فشل الخادم أثناء المسح الجديد لا يمسح أثر الانتهاء
    const failedScan = await connectTableSession(qrSession, {
      freshScanSignal: createCameraScanSignal(qrSession),
      deps: makeBaseDeps({
        storage,
        rpc: async () => {
          throw new Error('network error');
        },
      }),
    });
    assert.equal(failedScan.session, null);
    assert.equal(failedScan.errorKind, 'network');
    assert.equal(loadDeviceQrTrace(qrSession, storage)?.state, 'ended');

    // نجاح المسح الفعلي الجديد يتجاوز الأثر وينضم/ينشئ الجلسة ويحدّث الأثر إلى active
    const joinCalls: string[] = [];
    const okScan = await connectTableSession(qrSession, {
      freshScanSignal: createCameraScanSignal(qrSession),
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          joinCalls.push(fn);
          return {
            data: {
              restaurant_id: 'rest-1',
              table: { id: 't5', number: '5', service_status: 'open' },
              session: { id: 'sess-after-scan', status: 'open' },
            },
            error: null,
          };
        },
      }),
    });
    assert.deepEqual(joinCalls, ['join_or_create_table_session_v1']);
    assert.equal(okScan.session?.sessionId, 'sess-after-scan');
    assert.equal(loadDeviceQrTrace(qrSession, storage)?.state, 'active');
  });

  it('Fail Closed: deviceTrace active مع غياب session_hint لنفس authUid لا يُعامل كأول زيارة ولا يستدعي join', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_trace_active_no_hint';
    saveDeviceQrTrace(
      {
        qrPayload,
        lastAuthUid: 'anon-uid-1',
        state: 'active',
        updatedAt: Date.now(),
      },
      storage
    );

    const calls: string[] = [];
    const rpc: ConnectSessionDependencies['rpc'] = async (fn) => {
      calls.push(fn);
      throw new Error(`RPC must NOT be called automatically: ${fn}`);
    };

    const first = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({ storage, rpc }),
    });
    const retry = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({ storage, rpc }),
    });

    assert.equal(first.session, null);
    assert.equal(first.isClosed, false);
    assert.equal(first.errorKind, 'restore_unconfirmed');
    assert.equal(first.error, RESTORE_UNCONFIRMED_USER_MESSAGE);
    assert.equal(retry.session, null);
    assert.equal(retry.errorKind, 'restore_unconfirmed');
    assert.deepEqual(calls, []);
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
    assert.equal(loadDeviceQrTrace(qrPayload, storage)?.state, 'active');

    // رمز QR آخر بلا أي أثر محلي يُعامل كأول زيارة بشكل طبيعي
    const otherQrCalls: string[] = [];
    const otherQrResult = await connectTableSession('qr_fresh_other_table', {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          otherQrCalls.push(fn);
          return {
            data: {
              restaurant_id: 'rest-1',
              table: { id: 't9', number: '9', service_status: 'open' },
              session: { id: 'sess-t9', status: 'open' },
            },
            error: null,
          };
        },
      }),
    });
    assert.deepEqual(otherQrCalls, ['join_or_create_table_session_v1']);
    assert.equal(otherQrResult.session?.sessionId, 'sess-t9');
    assert.equal(loadDeviceQrTrace(qrPayload, storage)?.state, 'active');

    // مسح QR فعلي جديد على نفس الرمز يتجاوز الأثر ويستعيد/ينضم للجلسة المفتوحة
    const scanResult = await connectTableSession(qrPayload, {
      freshScanSignal: createCameraScanSignal(qrPayload),
      deps: makeBaseDeps({
        storage,
        rpc: async () => ({
          data: {
            restaurant_id: 'rest-1',
            table: { id: 't5', number: '5', service_status: 'open' },
            session: { id: 'sess-rejoined', status: 'open' },
          },
          error: null,
        }),
      }),
    });
    assert.equal(scanResult.session?.sessionId, 'sess-rejoined');
  });

  it('Fail Closed: deviceTrace ended يمنع حتى لو بقي session_hint قديم لنفس الهوية', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_trace_ended_with_stale_hint';
    storage.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`,
      JSON.stringify({ sessionId: 'sess-stale', qrPayload, authUid: 'anon-uid-1' })
    );
    saveDeviceQrTrace(
      {
        qrPayload,
        lastAuthUid: 'anon-uid-1',
        state: 'ended',
        endedReason: 'session_closed',
        updatedAt: Date.now(),
      },
      storage
    );

    const calls: string[] = [];
    const res = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          throw new Error(`No RPC should be called: ${fn}`);
        },
      }),
    });

    assert.equal(res.session, null);
    assert.equal(res.errorKind, 'session_closed');
    assert.deepEqual(calls, []);
    assert.equal(loadDeviceQrTrace(qrPayload, storage)?.state, 'ended');
  });
});

describe('classifyRealtimeSessionEvent — رفض كلمة close العامة', () => {
  it('يرفض أحداث تحتوي close دون دلالة صريحة لإغلاق الطاولة أو الجلسة أو الفاتورة', () => {
    assert.equal(classifyRealtimeSessionEvent({ event: 'channel_close' }), null);
    assert.equal(classifyRealtimeSessionEvent({ event: 'close_warning' }), null);
    assert.equal(classifyRealtimeSessionEvent({ event: 'disclosed_offer' }), null);
    assert.equal(classifyRealtimeSessionEvent({ event: 'menu_item_closed' }), null);
  });

  it('يميز بين table_closed وsession_closed وinvoice_closed بدقة', () => {
    assert.equal(
      classifyRealtimeSessionEvent({ event: 'table_closed' }),
      'table_closed'
    );
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'update',
        payload: { table: { service_status: 'CLOSED' } },
      }),
      'table_closed'
    );
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'session_closed',
        payload: { session: { status: 'closed' } },
      }),
      'session_closed'
    );
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'update',
        payload: { invoice: { status: 'CLOSED' } },
      }),
      'invoice_closed'
    );
  });
});

describe('اختبارات مساعدة: QR والفاتورة', () => {
  it('resolveQrFromLocation يستخرج /q/{token} بدقة', () => {
    const res = resolveQrFromLocation('/q/tbl_token_5', '');
    assert.equal(res.mode, 'live');
    assert.equal(res.qrPayload, 'tbl_token_5');
    assert.equal(res.reason, null);
  });

  it('mapSharedInvoiceResponse يطبّع حالة الفاتورة باستخدام toLowerCase', () => {
    const inv = mapSharedInvoiceResponse(
      {
        invoice: { id: 'inv-1', status: 'CLOSED' },
        items: [],
      },
      'sess-1'
    );
    assert.equal(inv.status, 'closed');
  });
});

describe('التحويل الإجباري للرئيسية وتصنيف P0001 الصريح عند إغلاق الجلسة/الفاتورة', () => {
  it('1. إغلاق الجلسة المؤكد (استجابة أو P0001 صريح) يفرض التحويل للرئيسية ويحفظ الآثار المحلية', async () => {
    // 1أ) P0001 صريح في restore_session_customer_v1
    const storage = createMemoryStorage();
    const qrPayload = 'qr_p0001_session_closed';
    storage.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`,
      JSON.stringify({ sessionId: 'sess-closed', qrPayload, authUid: 'anon-uid-1' })
    );

    const calls: string[] = [];
    const res = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          return {
            data: null,
            error: { code: 'P0001', message: 'Table session is closed' },
          };
        },
      }),
    });

    assert.deepEqual(calls, ['restore_session_customer_v1']);
    assert.equal(res.session, null);
    assert.equal(res.errorKind, 'session_closed');
    assert.equal(getForcedRedirectReason(res.errorKind), 'session_closed');
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage)?.reason, 'session_closed');
    assert.equal(loadDeviceQrTrace(qrPayload, storage)?.state, 'ended');

    // Refresh وRetry لا ينشئان جلسة جديدة بعد الإغلاق
    calls.length = 0;
    const afterRefresh = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calls.push(fn);
          throw new Error(`Unexpected RPC call after closure: ${fn}`);
        },
      }),
    });
    assert.deepEqual(calls, []);
    assert.equal(getForcedRedirectReason(afterRefresh.errorKind), 'session_closed');

    // 1ب) التحقق من أن '/q/' هي وجهة العودة الفعلية وتُظهر شاشة البداية
    assert.equal(QREZA_HOME_PATH, '/q/');
    const homeRes = resolveQrFromLocation(QREZA_HOME_PATH, '');
    assert.equal(homeRes.mode, 'live');
    assert.equal(homeRes.qrPayload, null);
    assert.equal(homeRes.reason, 'missing');
  });

  it('2. إغلاق الفاتورة المؤكد (P0001 صريح في restore/join أو invoiceStatus=closed في join) يفرض التحويل للرئيسية', async () => {
    const storage1 = createMemoryStorage();
    const qr1 = 'qr_p0001_invoice_closed';
    storage1.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qr1)}`,
      JSON.stringify({ sessionId: 'sess-inv', qrPayload: qr1, authUid: 'anon-uid-1' })
    );

    const res1 = await connectTableSession(qr1, {
      deps: makeBaseDeps({
        storage: storage1,
        rpc: async () => ({
          data: null,
          error: { code: 'P0001', message: 'Invoice is already closed' },
        }),
      }),
    });

    assert.equal(res1.errorKind, 'invoice_closed');
    assert.equal(getForcedRedirectReason(res1.errorKind), 'invoice_closed');
    assert.equal(loadEndedSessionMarker(qr1, 'anon-uid-1', storage1)?.reason, 'invoice_closed');
    assert.equal(loadDeviceQrTrace(qr1, storage1)?.endedReason, 'invoice_closed');

    // join يرجع invoice.status = CLOSED
    const storage2 = createMemoryStorage();
    const qr2 = 'qr_join_invoice_closed';
    const res2 = await connectTableSession(qr2, {
      deps: makeBaseDeps({
        storage: storage2,
        rpc: async () => ({
          data: {
            restaurant_id: 'rest-1',
            table: { id: 't5', number: '5', service_status: 'OPEN' },
            session: { id: 'sess-2', status: 'OPEN' },
            invoice: { id: 'inv-2', status: 'CLOSED' },
          },
          error: null,
        }),
      }),
    });

    assert.equal(res2.errorKind, 'invoice_closed');
    assert.equal(getForcedRedirectReason(res2.errorKind), 'invoice_closed');
    assert.equal(loadEndedSessionMarker(qr2, 'anon-uid-1', storage2)?.reason, 'invoice_closed');
    assert.equal(loadDeviceQrTrace(qr2, storage2)?.state, 'ended');
  });

  it('3. خطأ P0001 غير الصريح أو أخطاء Auth/الصلاحيات/البطاقة/الأصناف لا تُصنف إغلاقًا ولا تؤدي للتحويل', async () => {
    const nonCloseErrors = [
      { code: 'P0001', message: 'Unexpected server error' },
      { code: 'P0001', message: 'connection closed' },
      { code: 'P0001', message: 'card inactive' },
      { code: 'P0001', message: 'menu item archived' },
      { code: 'P0001', message: 'token ended' },
      { code: 'P0001', message: 'invalid QR token' },
      { code: 'P0001', message: 'Auth session expired' },
      { code: 'P0001', message: 'JWT expired' },
      { code: 'P0001', message: 'permission denied' },
      { code: '42501', message: 'permission denied for function restore_session_customer_v1' },
      { code: 'PGRST301', message: 'JWT expired' },
      { code: 'TABLE_CLOSED', message: 'Table is closed' },
      { code: 'P0001', message: 'Table is closed', details: '{"table_service_status":"closed"}' },
    ];

    for (const err of nonCloseErrors) {
      assert.equal(
        classifyExplicitSessionClosedError(err),
        null,
        `Should NOT classify as session/invoice closure: ${JSON.stringify(err)}`
      );
    }

    // التحقق من connectTableSession مع P0001 غير صريح
    const storage = createMemoryStorage();
    const qrPayload = 'qr_p0001_generic';
    storage.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`,
      JSON.stringify({ sessionId: 'sess-g', qrPayload, authUid: 'anon-uid-1' })
    );
    const genericRes = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async () => ({
          data: null,
          error: { code: 'P0001', message: 'Something went wrong' },
        }),
      }),
    });

    assert.equal(genericRes.errorKind, 'rpc_error');
    assert.equal(getForcedRedirectReason(genericRes.errorKind), null);
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
    assert.equal(loadDeviceQrTrace(qrPayload, storage), null);
  });

  it('4. خطأ الشبكة لا يؤدي إلى التحويل للرئيسية ولا يحفظ علامة انتهاء', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_net_err_no_redirect';
    const res = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async () => {
          throw new Error('fetch failed: network down');
        },
      }),
    });

    assert.equal(res.errorKind, 'network');
    assert.equal(getForcedRedirectReason(res.errorKind), null);
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
  });

  it('5-6. نصوص P0001 الصريحة باللغة العربية والإنجليزية وحقول JSON في details تُصنف بدقة، والمسح الجديد ينضم/ينشئ بعد الإغلاق', async () => {
    assert.equal(
      classifyExplicitSessionClosedError({ code: 'P0001', message: 'انتهت جلسة الطاولة' }),
      'session_closed'
    );
    assert.equal(
      classifyExplicitSessionClosedError({ code: 'P0001', message: 'session membership revoked' }),
      'session_closed'
    );
    assert.equal(
      classifyExplicitSessionClosedError({ code: 'P0001', message: 'تم إغلاق الفاتورة' }),
      'invoice_closed'
    );
    assert.equal(
      classifyExplicitSessionClosedError({
        code: 'P0001',
        message: 'Operation denied',
        details: JSON.stringify({ invoice_status: 'closed' }),
      }),
      'invoice_closed'
    );
    assert.equal(
      classifyExplicitSessionClosedError({
        code: 'P0001',
        message: 'Operation denied',
        details: JSON.stringify({ session_status: 'revoked' }),
      }),
      'session_closed'
    );

    // بعد إغلاق مؤكد عبر P0001، المسح الفعلي الجديد ينضم لجلسة مفتوحة ويعيد deviceQrTrace إلى active
    const storage = createMemoryStorage();
    const qrPayload = 'qr_p0001_then_scan';
    storage.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`,
      JSON.stringify({ sessionId: 'sess-old', qrPayload, authUid: 'anon-uid-1' })
    );

    const closed = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async () => ({
          data: null,
          error: { code: 'P0001', message: 'session ended' },
        }),
      }),
    });
    assert.equal(closed.errorKind, 'session_closed');
    assert.equal(loadDeviceQrTrace(qrPayload, storage)?.state, 'ended');

    const reopened = await connectTableSession(qrPayload, {
      freshScanSignal: createCameraScanSignal(qrPayload),
      deps: makeBaseDeps({
        storage,
        rpc: async () => ({
          data: {
            restaurant_id: 'rest-1',
            table: { id: 't5', number: '5', service_status: 'open' },
            session: { id: 'sess-new-after-p0001', status: 'open' },
          },
          error: null,
        }),
      }),
    });
    assert.equal(reopened.session?.sessionId, 'sess-new-after-p0001');
    assert.equal(loadEndedSessionMarker(qrPayload, 'anon-uid-1', storage), null);
    assert.equal(loadDeviceQrTrace(qrPayload, storage)?.state, 'active');
  });

  it('7-8. منسق التحويل الإجباري يلغي اشتراكات Realtime ويفرغ الواجهة فورًا، يعدّ 3→2→1 ثم يحول مرة واحدة فقط', () => {
    const events: string[] = [];
    let currentTime = 10_000;
    let activeCb: (() => void) | null = null;
    let intervalCount = 0;
    const fireTick = () => {
      if (activeCb) activeCb();
    };

    const coordinator = createForcedExitCoordinator({
      cleanupRealtime: () => events.push('cleanupRealtime'),
      clearUiState: () => events.push('clearUiState'),
      onCountdownTick: (reason, secondsLeft) => {
        events.push(`tick:${reason}:${secondsLeft}`);
      },
      navigateHome: (reason, message) => {
        events.push(`navigateHome:${reason}`);
        assert.equal(message, SESSION_ENDED_REDIRECT_MESSAGE);
      },
      now: () => currentTime,
      setInterval: (cb) => {
        intervalCount += 1;
        activeCb = cb;
        return intervalCount;
      },
      clearInterval: () => {
        activeCb = null;
      },
    });

    assert.equal(coordinator.hasTriggered(), false);
    assert.equal(coordinator.trigger('session_closed'), true);
    assert.equal(coordinator.hasTriggered(), true);
    assert.equal(intervalCount, 1);

    // استدعاءات إضافية متزامنة (مثل Realtime + refreshInvoice + bootstrap) لا تشغّل مؤقتًا ثانيًا ولا تكرر التحويل
    assert.equal(coordinator.trigger('invoice_closed'), false);
    assert.equal(coordinator.trigger('session_closed'), false);
    assert.equal(intervalCount, 1);

    currentTime = 11_000;
    fireTick();
    currentTime = 12_000;
    fireTick();
    currentTime = 13_000;
    fireTick();

    assert.equal(activeCb, null);
    assert.deepEqual(events, [
      'tick:session_closed:3',
      'cleanupRealtime',
      'clearUiState',
      'tick:session_closed:2',
      'tick:session_closed:1',
      'navigateHome:session_closed',
    ]);
  });
});

describe('الخروج الكامل إلى شاشة البداية "/" ومنع بقاء زر طلب النادل أو عناصر الجلسة القديمة', () => {
  it('RpcCallError يحفظ بيانات الخطأ الكاملة لتصنيف إغلاق الجلسة/الفاتورة من RPCs الحية', () => {
    const err = new RpcCallError('No active table session', {
      code: 'P0001',
      message: 'No active table session',
      details: JSON.stringify({ session_status: 'closed' }),
      hint: 'rescan',
    });

    const extracted = extractRpcErrorFromUnknown(err);
    assert.deepEqual(extracted, {
      code: 'P0001',
      message: 'No active table session',
      details: JSON.stringify({ session_status: 'closed' }),
      hint: 'rescan',
    });
    assert.equal(classifyExplicitSessionClosedError(extracted), 'session_closed');

    // أخطاء عضوية جلسة الطاولة الصريحة فقط -> session_closed
    for (const msg of [
      'session membership revoked',
      'table session membership is revoked',
      'session customer membership ended',
      'not an active session member',
      'not an active table session member',
      'session membership is not active',
      'customer is not an active member of this table session',
    ]) {
      assert.equal(
        classifyExplicitSessionClosedError({ code: 'P0001', message: msg }),
        'session_closed',
        `Expected session_closed for: "${msg}"`
      );
    }

    // أخطاء عضوية عامة أو غير مرتبطة بجلسة الطاولة -> null (لا تؤدي للخروج)
    for (const msg of [
      'restaurant staff membership revoked',
      'subscription membership inactive',
      'organization membership revoked',
      'loyalty membership ended',
      'customer membership revoked',
      'membership revoked',
      'membership is not active',
      'not an active member',
      'not an active staff member',
    ]) {
      assert.equal(
        classifyExplicitSessionClosedError({ code: 'P0001', message: msg }),
        null,
        `Expected null (must NOT exit) for: "${msg}"`
      );
    }

    // P0001 عام أو خطأ شبكة لا يتحول إلى إغلاق
    assert.equal(
      classifyExplicitSessionClosedError({ code: 'P0001', message: 'internal failure' }),
      null
    );
    assert.equal(extractRpcErrorFromUnknown(new Error('fetch failed')), null);
  });

  it('شاشة البداية "/" تعرض زر «مسح QR بالكاميرا» وتخفي تمامًا زر «طلب النادل» والمنيو والسلة والفاتورة وإعادة المحاولة', () => {
    const homeResolution = resolveQrFromLocation('/', '');
    assert.equal(homeResolution.mode, 'live');
    assert.equal(homeResolution.qrPayload, null);
    assert.equal(homeResolution.reason, 'missing');

    const html = renderToStaticMarkup(
      createElement(InvalidTableScreen, {
        settings: {
          restaurantName: 'QREZA Menu',
          restaurantDesc: 'اطلب مباشرة من طاولتك بسهولة',
          bannerUrl: '',
          isOpen: true,
          workingHours: '',
          features: {
            serviceFeeEnabled: false,
            taxEnabled: false,
            discountEnabled: false,
            couponsEnabled: false,
            addonsEnabled: true,
            sizesEnabled: true,
            notesEnabled: true,
            callWaiterEnabled: true,
            requestBillEnabled: true,
            showOrderStatusToCustomer: true,
            showPrepTime: true,
            showFeeBreakdownToCustomer: false,
            minOrderEnabled: false,
            itemAvailabilityTimeEnabled: false,
          },
          afterBillPolicy: 'warn_allow',
          pricing: {
            serviceFeeType: 'percent',
            serviceFeeValue: 0,
            taxPercent: 0,
            taxInclusive: true,
            discountType: 'fixed',
            discountValue: 0,
            discountScope: 'items',
            minOrderAmount: 0,
          },
          coupons: [],
        },
        reason: 'missing',
        rawParam: null,
        onScanQrToken: () => undefined,
      })
    );

    assert.ok(html.includes('لم يتم تحديد الطاولة'));
    assert.ok(html.includes('مسح QR بالكاميرا'));
    assert.ok(!html.includes('طلب النادل'));
    assert.ok(!html.includes('طلب الفاتورة'));
    assert.ok(!html.includes('إعادة المحاولة'));
    assert.ok(!html.includes('لا توجد أصناف متاحة'));
  });

  it('عقد البنية المعمارية: App يفصل شاشة البداية عن LiveCustomerApp وLiveCustomerApp يمسح جميع عناصر الجلسة القديمة دون reload', () => {
    const appSrc = readFileSync('src/App.tsx', 'utf8');
    const liveSrc = readFileSync('src/components/live/LiveCustomerApp.tsx', 'utf8');

    // App لا يركب LiveCustomerApp عند غياب qrPayload ويعرض InvalidTableScreen مباشرة
    assert.ok(appSrc.includes('if (!resolution.qrPayload || resolution.reason)'));
    assert.ok(appSrc.includes('<InvalidTableScreen'));
    assert.ok(appSrc.includes('window.history.replaceState({}, \'\', QREZA_HOME_PATH)'));
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    assert.ok(!/window\.location\.reload\s*\(/.test(stripComments(appSrc)));
    assert.ok(!/window\.location\.reload\s*\(/.test(stripComments(liveSrc)));

    // LiveCustomerApp يمسح المنيو والفاتورة والسلة والإشعارات وحالة النوافذ والنادل بالكامل
    for (const resetLine of [
      'setSession(null);',
      'setInvoice(null);',
      'setCategories([]);',
      'setItems([]);',
      'setModifierGroups([]);',
      'setNotifications([]);',
      'setCart([]);',
      'setIsCartOpen(false);',
      'setIsOrderStatusOpen(false);',
      'setIsBillOpen(false);',
      'setIsWaiterOpen(false);',
      'setWaiterCooldownUntil(0);',
    ]) {
      assert.ok(
        liveSrc.includes(resetLine),
        `Expected LiveCustomerApp clearLiveSessionUi to include: ${resetLine}`
      );
    }

    // التحقق من فحص إغلاق الجلسة/الفاتورة الصريح في جميع مسارات RPC الحية
    const closedCheckMatches = liveSrc.match(/handleRpcErrorIfClosed\(/g) ?? [];
    assert.ok(closedCheckMatches.length >= 6);
  });
});

describe('نظام الخروج التلقائي بعد 3 ثوانٍ مع exitDeadlineAt المطلق والتحويل إلى /q/', () => {
  function createFakeTimerHarness(startTime: number) {
    let now = startTime;
    let nextId = 1;
    const intervals = new Map<number, () => void>();
    return {
      getNow: () => now,
      advanceBy: (ms: number) => {
        now += ms;
        for (const cb of [...intervals.values()]) {
          cb();
        }
      },
      setInterval: (cb: () => void) => {
        const id = nextId++;
        intervals.set(id, cb);
        return id;
      },
      clearInterval: (id: unknown) => {
        intervals.delete(id as number);
      },
      activeIntervalCount: () => intervals.size,
      totalStarted: () => nextId - 1,
    };
  }

  it('1. إغلاق الجلسة يبدأ مؤقتًا واحدًا مدته 3 ثوانٍ ويحفظ exitDeadlineAt', () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_000_000;
    const marker = markSessionEnded('qr_timer_1', 'uid-1', 'session_closed', storage, {
      now: t0,
    });
    assert.equal(marker?.endedAt, t0);
    assert.equal(marker?.exitDeadlineAt, t0 + SESSION_EXIT_COUNTDOWN_MS);
    assert.equal(
      loadDeviceQrTrace('qr_timer_1', storage)?.exitDeadlineAt,
      t0 + SESSION_EXIT_COUNTDOWN_MS
    );

    const timer = createFakeTimerHarness(t0);
    const ticks: number[] = [];
    let navigated = 0;
    const coordinator = createForcedExitCoordinator({
      onCountdownTick: (_r, sec) => ticks.push(sec),
      navigateHome: () => {
        navigated += 1;
      },
      now: timer.getNow,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    });

    coordinator.trigger('session_closed', undefined, marker?.exitDeadlineAt);
    assert.equal(timer.totalStarted(), 1);
    assert.equal(timer.activeIntervalCount(), 1);
    assert.deepEqual(ticks, [3]);
    assert.equal(navigated, 0);

    timer.advanceBy(1000);
    assert.deepEqual(ticks, [3, 2]);
    assert.equal(navigated, 0);

    timer.advanceBy(1000);
    assert.deepEqual(ticks, [3, 2, 1]);
    assert.equal(navigated, 0);

    timer.advanceBy(1000);
    assert.equal(navigated, 1);
    assert.equal(timer.activeIntervalCount(), 0);
  });

  it('2. تحديث الصفحة بعد ثانية واحدة لا يعيد ضبط المؤقت إلى 3 ثوانٍ بل يكمل المدة المتبقية فقط', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_refresh_mid_countdown';
    const t0 = 1_700_000_010_000;

    // أول تأكيد إغلاق عند t0
    const initialMarker = markSessionEnded(
      qrPayload,
      'uid-refresh',
      'session_closed',
      storage,
      { now: t0 }
    );
    const originalDeadline = initialMarker!.exitDeadlineAt!;
    assert.equal(originalDeadline, t0 + 3000);

    // بعد ثانية واحدة يحدّث العميل الصفحة
    const t1 = t0 + 1000;
    const calls: string[] = [];
    const refreshed = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-refresh' }),
        now: () => t1,
        rpc: async (fn) => {
          calls.push(fn);
          return { data: null, error: null };
        },
      }),
    });

    assert.deepEqual(calls, []);
    assert.equal(refreshed.errorKind, 'session_closed');
    assert.equal(refreshed.exitDeadlineAt, originalDeadline);

    // حتى لو أُعيد استدعاء markSessionEnded لنفس الإغلاق لا يتغير exitDeadlineAt
    const secondCall = markSessionEnded(
      qrPayload,
      'uid-refresh',
      'invoice_closed',
      storage,
      { now: t1 + 500 }
    );
    assert.equal(secondCall?.exitDeadlineAt, originalDeadline);

    const timer = createFakeTimerHarness(t1);
    const ticks: number[] = [];
    let navigated = 0;
    const coordinator = createForcedExitCoordinator({
      onCountdownTick: (_r, sec) => ticks.push(sec),
      navigateHome: () => {
        navigated += 1;
      },
      now: timer.getNow,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    });

    coordinator.trigger('session_closed', undefined, refreshed.exitDeadlineAt);
    assert.deepEqual(ticks, [2]);
    timer.advanceBy(1000);
    assert.deepEqual(ticks, [2, 1]);
    assert.equal(navigated, 0);
    timer.advanceBy(1000);
    assert.equal(navigated, 1);
  });

  it('3. تحديث الصفحة بعد انتهاء المهلة يحوّل فورًا دون أي انتظار أو مؤقت', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_expired_refresh';
    const t0 = 1_700_000_020_000;
    markSessionEnded(qrPayload, 'uid-exp', 'invoice_closed', storage, { now: t0 });

    const tExpired = t0 + 4500;
    const refreshed = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-exp' }),
        now: () => tExpired,
        rpc: async () => {
          throw new Error('Must NOT call RPC after session ended');
        },
      }),
    });

    assert.equal(refreshed.errorKind, 'invoice_closed');
    assert.equal(refreshed.exitDeadlineAt, t0 + 3000);
    assert.equal(getExitCountdownSnapshot(refreshed.exitDeadlineAt!, tExpired).isExpired, true);

    const timer = createFakeTimerHarness(tExpired);
    const events: string[] = [];
    const coordinator = createForcedExitCoordinator({
      cleanupRealtime: () => events.push('cleanupRealtime'),
      clearUiState: () => events.push('clearUiState'),
      onCountdownTick: () => events.push('tick'),
      navigateHome: (reason) => events.push(`navigate:${reason}`),
      now: timer.getNow,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    });

    coordinator.trigger('invoice_closed', undefined, refreshed.exitDeadlineAt);
    assert.equal(timer.totalStarted(), 0);
    assert.deepEqual(events, [
      'cleanupRealtime',
      'clearUiState',
      'navigate:invoice_closed',
    ]);
  });

  it('4. فتح الرابط القديم بعد إغلاق الجلسة لا ينشئ جلسة جديدة ويحوّل إلى /q/', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_old_link';
    const t0 = 1_700_000_030_000;
    markSessionEnded(qrPayload, 'uid-old', 'session_closed', storage, { now: t0 });

    const rpcCalls: string[] = [];
    const res = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-old' }),
        now: () => t0 + 60_000,
        rpc: async (fn) => {
          rpcCalls.push(fn);
          return { data: null, error: null };
        },
      }),
    });

    assert.deepEqual(rpcCalls, []);
    assert.equal(res.session, null);
    assert.equal(res.errorKind, 'session_closed');
    assert.equal(QREZA_HOME_PATH, '/q/');
    const home = resolveQrFromLocation(QREZA_HOME_PATH, '');
    assert.equal(home.qrPayload, null);
    assert.equal(home.reason, 'missing');
  });

  it('5. انقطاع Realtime لا يُصنَّف كإغلاق ولا يبدأ مؤقت خروج', () => {
    assert.equal(classifyRealtimeSessionEvent({ event: 'DISCONNECT' }), null);
    assert.equal(classifyRealtimeSessionEvent({ event: 'CHANNEL_ERROR' }), null);
    assert.equal(classifyRealtimeSessionEvent({ status: 'TIMED_OUT' }), null);
    assert.equal(classifyRealtimeSessionEvent({ event: 'system', payload: { status: 'closed' } }), null);
    assert.equal(classifyRealtimeSessionEvent(null), null);
  });

  it('6. خطأ P0001 عام غير صريح لا يُصنَّف كإغلاق ولا يبدأ مؤقت خروج', () => {
    const generic = { code: 'P0001', message: 'unexpected server error' };
    assert.equal(classifyExplicitSessionClosedError(generic), null);
    assert.equal(getForcedRedirectReason('rpc_error'), null);
    assert.equal(getForcedRedirectReason('network'), null);
    assert.equal(getForcedRedirectReason('auth'), null);
    assert.equal(getForcedRedirectReason('table_closed'), null);
  });

  it('7. تأكيد الإغلاق الصريح من الخادم (restore/join/Realtime) يعيد exitDeadlineAt ويبدأ الخروج', async () => {
    // أ) عبر Realtime
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'session_closed',
        payload: { session_status: 'closed' },
      }),
      'session_closed'
    );
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'invoice_closed',
        payload: { invoice_status: 'closed' },
      }),
      'invoice_closed'
    );

    // ب) عبر restore_session_customer_v1 مع P0001 صريح
    const storage = createMemoryStorage();
    const qrPayload = 'qr_explicit_close';
    const t0 = 1_700_000_040_000;
    storage.setItem(
      `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`,
      JSON.stringify({ sessionId: 'sess-1', qrPayload, authUid: 'uid-x' })
    );

    const res = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-x' }),
        now: () => t0,
        rpc: async () => ({
          data: null,
          error: { code: 'P0001', message: 'session membership revoked' },
        }),
      }),
    });

    assert.equal(res.errorKind, 'session_closed');
    assert.equal(res.exitDeadlineAt, t0 + 3000);
    assert.equal(getForcedRedirectReason(res.errorKind), 'session_closed');
  });

  it('8. مسح QR فعلي جديد بالكاميرا يسمح بمحاولة فتح جلسة جديدة ويمسح الأثر فقط عند تأكيد الخادم', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_fresh_scan_after_countdown';
    markSessionEnded(qrPayload, 'uid-scan', 'session_closed', storage, {
      now: 1_700_000_050_000,
    });

    const scanSignal = createCameraScanSignal(qrPayload);
    const calls: string[] = [];
    const opened = await connectTableSession(qrPayload, {
      freshScanSignal: scanSignal,
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-scan' }),
        now: () => 1_700_000_060_000,
        rpc: async (fn) => {
          calls.push(fn);
          return {
            data: {
              restaurant_id: 'rest-1',
              table: { id: 't5', number: '5', service_status: 'open' },
              session: { id: 'sess-fresh-open', status: 'open' },
            },
            error: null,
          };
        },
      }),
    });

    assert.deepEqual(calls, ['join_or_create_table_session_v1']);
    assert.equal(opened.session?.sessionId, 'sess-fresh-open');
    assert.equal(loadEndedSessionMarker(qrPayload, 'uid-scan', storage), null);
    assert.equal(loadDeviceQrTrace(qrPayload, storage)?.state, 'active');
    assert.equal(loadDeviceQrTrace(qrPayload, storage)?.exitDeadlineAt, undefined);
  });

  it('9. إشارات الإغلاق المتكررة لا تنشئ عدة مؤقتات ولا تغير exitDeadlineAt المحفوظ', () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_000_070_000;
    const m1 = markSessionEnded('qr_dup', 'uid-dup', 'session_closed', storage, { now: t0 });
    const m2 = markSessionEnded('qr_dup', 'uid-dup', 'invoice_closed', storage, { now: t0 + 1500 });
    assert.equal(m1?.exitDeadlineAt, t0 + 3000);
    assert.equal(m2?.exitDeadlineAt, t0 + 3000);

    const timer = createFakeTimerHarness(t0);
    let navCalls = 0;
    const coordinator = createForcedExitCoordinator({
      navigateHome: () => {
        navCalls += 1;
      },
      now: timer.getNow,
      setInterval: timer.setInterval,
      clearInterval: timer.clearInterval,
    });

    assert.equal(coordinator.trigger('session_closed', undefined, m1?.exitDeadlineAt), true);
    assert.equal(coordinator.trigger('invoice_closed', undefined, t0 + 9000), false);
    assert.equal(coordinator.trigger('session_closed', undefined, t0 + 12000), false);
    assert.equal(timer.totalStarted(), 1);
    timer.advanceBy(3000);
    assert.equal(navCalls, 1);
  });

  it('10. واجهة المطعم لا تظهر أثناء شاشة العدّ التنازلي وتُعرض الرسالة والعدّ الصحيحان (3 → 2 → 1)', () => {
    for (const sec of [3, 2, 1] as const) {
      const html = renderToStaticMarkup(
        createElement(SessionClosingOverlay, { secondsLeft: sec })
      );
      assert.ok(html.includes(SESSION_CLOSING_TITLE));
      assert.ok(html.includes(getSessionClosingSubtitle(sec)));
      assert.ok(html.includes(`>${sec}<`));
      assert.ok(!html.includes('طلب النادل'));
      assert.ok(!html.includes('طلب الفاتورة'));
      assert.ok(!html.includes('إعادة المحاولة'));
    }

    const liveSrc = readFileSync('src/components/live/LiveCustomerApp.tsx', 'utf8');
    assert.ok(liveSrc.includes('if (closingState)'));
    assert.ok(liveSrc.includes('<SessionClosingOverlay secondsLeft={closingState.secondsLeft} />'));
    assert.ok(liveSrc.includes('exitCoordinatorRef.current?.cancel();'));
    const realtimeSrc = readFileSync('src/services/realtimeService.ts', 'utf8');
    assert.ok(!realtimeSrc.includes('DISCONNECT'));
  });
});

describe('إصلاح اختفاء المنيو وظهور شاشة الإغلاق والعدّ التنازلي قبل التنظيف', () => {
  function createFakeClock(startTime: number) {
    let now = startTime;
    let nextId = 1;
    const intervals = new Map<number, () => void>();
    return {
      now: () => now,
      advance: (ms: number) => {
        now += ms;
        for (const cb of [...intervals.values()]) cb();
      },
      setInterval: (cb: () => void) => {
        const id = nextId++;
        intervals.set(id, cb);
        return id;
      },
      clearInterval: (id: unknown) => {
        intervals.delete(id as number);
      },
      startedCount: () => nextId - 1,
    };
  }

  it('1. المنيو لا تختفي قبل التحقق من حالة الإغلاق ويُمنع تداخل طلبات التحقق', async () => {
    let appliedCount = 0;
    let verifyCount = 0;
    let inFlight = false;
    let resolveVerify!: (v: 'unconfirmed') => void;
    const pendingVerify = new Promise<'unconfirmed'>((resolve) => {
      resolveVerify = resolve;
    });

    const first = processMenuRefreshDecision({
      previousCategoryCount: 3,
      nextMenu: { categories: [] },
      hasActiveSession: true,
      isVerificationInFlight: inFlight,
      isExitTriggered: () => false,
      setVerificationInFlight: (v) => {
        inFlight = v;
      },
      verifyServerClosure: async () => {
        verifyCount += 1;
        return pendingVerify;
      },
      onApplyMenu: () => {
        appliedCount += 1;
      },
      onConfirmClose: () => {
        throw new Error('Must not close before verification completes');
      },
    });

    // أثناء انتظار التحقق، تبقى المنيو كما هي وأي تحديث متزامن لا يكرر طلب التحقق
    assert.equal(appliedCount, 0);
    assert.equal(verifyCount, 1);
    assert.equal(inFlight, true);

    const second = await processMenuRefreshDecision({
      previousCategoryCount: 3,
      nextMenu: { categories: [] },
      hasActiveSession: true,
      isVerificationInFlight: inFlight,
      isExitTriggered: () => false,
      verifyServerClosure: async () => {
        verifyCount += 1;
        return 'unconfirmed';
      },
      onApplyMenu: () => {
        appliedCount += 1;
      },
      onConfirmClose: () => undefined,
    });

    assert.equal(second, 'deferred_in_flight');
    assert.equal(verifyCount, 1);

    resolveVerify('unconfirmed');
    assert.equal(await first, 'kept_unconfirmed');
    assert.equal(appliedCount, 0);
    assert.equal(inFlight, false);
  });

  it('2. وصول منيو فارغ مع فاتورة وجلسة مفتوحتين لا يؤدي إلى الإغلاق', async () => {
    let applied = false;
    let closed = false;
    const result = await processMenuRefreshDecision({
      previousCategoryCount: 2,
      nextMenu: { categories: [] },
      hasActiveSession: true,
      isVerificationInFlight: false,
      isExitTriggered: () => false,
      verifyServerClosure: async () => 'open',
      onApplyMenu: () => {
        applied = true;
      },
      onConfirmClose: () => {
        closed = true;
      },
    });

    assert.equal(result, 'applied_empty_open');
    assert.equal(applied, true);
    assert.equal(closed, false);

    assert.deepEqual(
      classifySharedInvoiceClosure({ invoice_id: 'inv-1', status: 'open' }),
      { closureReason: null, confirmedOpen: true }
    );
    assert.deepEqual(
      classifySharedInvoiceClosure(null),
      { closureReason: null, confirmedOpen: false }
    );
  });

  it('3. تأكيد إغلاق الفاتورة (بما فيه closed/settled/paid) يشغّل شاشة العدّ التنازلي دون مسح المنيو أولًا', async () => {
    assert.deepEqual(
      classifySharedInvoiceClosure({ invoice_id: 'inv-1', invoice_status: 'closed' }),
      { closureReason: 'invoice_closed', confirmedOpen: false }
    );
    assert.deepEqual(
      classifySharedInvoiceClosure({ invoice: { status: 'settled' } }),
      { closureReason: 'invoice_closed', confirmedOpen: false }
    );
    assert.deepEqual(
      classifySharedInvoiceClosure({ invoice: { status: 'paid' } }),
      { closureReason: 'invoice_closed', confirmedOpen: false }
    );

    const clock = createFakeClock(1_700_100_000_000);
    const events: string[] = [];
    const coordinator = createForcedExitCoordinator({
      onCountdownTick: (reason, sec) => events.push(`overlay:${reason}:${sec}`),
      cleanupRealtime: () => events.push('cleanupRealtime'),
      clearUiState: () => events.push('clearUiState'),
      navigateHome: (reason) => events.push(`navigate:${reason}`),
      now: clock.now,
      setInterval: clock.setInterval,
      clearInterval: clock.clearInterval,
    });

    let menuApplied = false;
    const outcome = await processMenuRefreshDecision({
      previousCategoryCount: 4,
      nextMenu: { categories: [] },
      hasActiveSession: true,
      isVerificationInFlight: false,
      isExitTriggered: () => coordinator.hasTriggered(),
      verifyServerClosure: async () => 'invoice_closed',
      onApplyMenu: () => {
        menuApplied = true;
      },
      onConfirmClose: (reason) => {
        if (reason === 'invoice_closed' || reason === 'session_closed') {
          coordinator.trigger(reason, undefined, clock.now() + 3000);
        }
      },
    });

    assert.equal(outcome, 'closed');
    assert.equal(menuApplied, false);
    assert.deepEqual(events.slice(0, 3), [
      'overlay:invoice_closed:3',
      'cleanupRealtime',
      'clearUiState',
    ]);
    clock.advance(3000);
    assert.equal(events.at(-1), 'navigate:invoice_closed');
  });

  it('4. تأكيد إغلاق الجلسة أو الفاتورة عبر Realtime بأشكال payload المختلفة يؤدي للخروج الصريح', () => {
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'session_ended',
        payload: { session_status: 'ended' },
      }),
      'session_closed'
    );
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'broadcast',
        payload: { event_type: 'invoice.settled', data: { invoice_status: 'settled' } },
      }),
      'invoice_closed'
    );
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'update',
        payload: { entity: 'invoices', data: { status: 'paid' } },
      }),
      'invoice_closed'
    );
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'update',
        payload: { entity: 'table_sessions', new: { status: 'closed' } },
      }),
      'session_closed'
    );
    // التمييز بين table_closed و session_closed و invoice_closed
    assert.equal(
      classifyRealtimeSessionEvent({
        event: 'table_closed',
        payload: { table_service_status: 'closed' },
      }),
      'table_closed'
    );
    // أحداث عادية وانقطاعات لا تُعد إغلاقًا
    assert.equal(
      classifyRealtimeSessionEvent({ event: 'update', payload: { status: 'closed' } }),
      null
    );
    assert.equal(
      classifyRealtimeSessionEvent({ event: 'system', payload: { entity: 'session', status: 'closed' } }),
      null
    );
  });

  it('5. اكتشاف إغلاق الجلسة/الفاتورة عبر فحص الخادم (restore_session_customer_v1) حتى لو لم يصل Realtime', async () => {
    const calls: string[] = [];
    const closedByInvoice = await checkActiveSessionClosure(
      'sess-1',
      'qr_1',
      'uid-1',
      {
        rpc: async (fn) => {
          calls.push(fn);
          return {
            data: {
              restaurant_id: 'r1',
              table: { id: 't1', number: '1', service_status: 'open' },
              session: { id: 'sess-1', status: 'open' },
              invoice: { id: 'inv-1', status: 'settled' },
            },
            error: null,
          };
        },
      }
    );
    assert.deepEqual(calls, ['restore_session_customer_v1']);
    assert.equal(closedByInvoice, 'invoice_closed');

    const closedBySession = await checkActiveSessionClosure(
      'sess-1',
      'qr_1',
      'uid-1',
      {
        rpc: async () => ({
          data: null,
          error: { code: 'P0001', message: 'not an active session member' },
        }),
      }
    );
    assert.equal(closedBySession, 'session_closed');
  });

  it('6. فشل الشبكة أو الصلاحيات أو P0001 العام لا يؤدي إلى إغلاق كاذب ولا يمسح المنيو', async () => {
    const netOutcome = await checkActiveSessionClosure('sess-1', 'qr_1', 'uid-1', {
      rpc: async () => {
        throw new Error('fetch failed');
      },
    });
    assert.equal(netOutcome, 'unconfirmed');

    const genericP0001 = await checkActiveSessionClosure('sess-1', 'qr_1', 'uid-1', {
      rpc: async () => ({
        data: null,
        error: { code: 'P0001', message: 'temporary rpc failure' },
      }),
    });
    assert.equal(genericP0001, 'unconfirmed');

    const permDenied = await checkActiveSessionClosure('sess-1', 'qr_1', 'uid-1', {
      rpc: async () => ({
        data: null,
        error: { code: '42501', message: 'permission denied' },
      }),
    });
    assert.equal(permDenied, 'unconfirmed');
  });

  it('7. فشل تنظيف الواجهة أو Realtime لا يمنع ظهور شاشة الإغلاق ولا يوقف العدّ التنازلي', () => {
    const clock = createFakeClock(1_700_200_000_000);
    const ticks: number[] = [];
    let navigated = false;
    const coordinator = createForcedExitCoordinator({
      onCountdownTick: (_r, sec) => ticks.push(sec),
      cleanupRealtime: () => {
        throw new Error('cleanup realtime threw');
      },
      clearUiState: () => {
        throw new Error('clear ui threw');
      },
      navigateHome: () => {
        navigated = true;
      },
      now: clock.now,
      setInterval: clock.setInterval,
      clearInterval: clock.clearInterval,
    });

    assert.equal(coordinator.trigger('session_closed', undefined, clock.now() + 3000), true);
    assert.deepEqual(ticks, [3]);
    clock.advance(1000);
    clock.advance(1000);
    clock.advance(1000);
    assert.deepEqual(ticks, [3, 2, 1]);
    assert.equal(navigated, true);
  });

  it('8-12. مؤقت واحد، ثبات exitDeadlineAt، انتقال فوري لـ /q/، منع join التلقائي، واستمرار المسح الجديد بالكاميرا', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_full_final_flow';
    const t0 = 1_700_300_000_000;
    const m1 = markSessionEnded(qrPayload, 'uid-final', 'invoice_closed', storage, {
      now: t0,
    });
    assert.equal(m1?.exitDeadlineAt, t0 + 3000);

    // 8) لا يبدأ أكثر من مؤقت واحد
    const clock = createFakeClock(t0);
    const coordinator = createForcedExitCoordinator({
      navigateHome: () => undefined,
      now: clock.now,
      setInterval: clock.setInterval,
      clearInterval: clock.clearInterval,
    });
    assert.equal(coordinator.trigger('invoice_closed', undefined, m1?.exitDeadlineAt), true);
    assert.equal(coordinator.trigger('session_closed', undefined, t0 + 9999), false);
    assert.equal(clock.startedCount(), 1);

    // 9 & 11) تحديث الصفحة يحافظ على exitDeadlineAt ويمنع join_or_create_table_session_v1
    const rpcCalls: string[] = [];
    const midRefresh = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-final' }),
        now: () => t0 + 1200,
        rpc: async (fn) => {
          rpcCalls.push(fn);
          return { data: null, error: null };
        },
      }),
    });
    assert.deepEqual(rpcCalls, []);
    assert.equal(midRefresh.exitDeadlineAt, t0 + 3000);

    // 10) انتهاء الموعد يؤدي إلى انتقال فوري إلى /q/ دون تشغيل مؤقت
    const expiredClock = createFakeClock(t0 + 4000);
    let immediateNav = false;
    const expiredCoordinator = createForcedExitCoordinator({
      navigateHome: () => {
        immediateNav = true;
      },
      now: expiredClock.now,
      setInterval: expiredClock.setInterval,
      clearInterval: expiredClock.clearInterval,
    });
    expiredCoordinator.trigger('invoice_closed', undefined, midRefresh.exitDeadlineAt);
    assert.equal(expiredClock.startedCount(), 0);
    assert.equal(immediateNav, true);
    assert.equal(QREZA_HOME_PATH, '/q/');

    // 12) مسح QR فعلي جديد بالكاميرا يفتح جلسة جديدة بعد تأكيد الخادم
    const scanCalls: string[] = [];
    const reopened = await connectTableSession(qrPayload, {
      freshScanSignal: createCameraScanSignal(qrPayload),
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-final' }),
        now: () => t0 + 10_000,
        rpc: async (fn) => {
          scanCalls.push(fn);
          return {
            data: {
              restaurant_id: 'rest-1',
              table: { id: 't5', number: '5', service_status: 'open' },
              session: { id: 'sess-reopened', status: 'open' },
            },
            error: null,
          };
        },
      }),
    });
    assert.deepEqual(scanCalls, ['join_or_create_table_session_v1']);
    assert.equal(reopened.session?.sessionId, 'sess-reopened');
    assert.equal(loadEndedSessionMarker(qrPayload, 'uid-final', storage), null);
    assert.equal(loadDeviceQrTrace(qrPayload, storage)?.state, 'active');

    // تحقق سريع من عرض SessionClosingOverlay دون عناصر الجلسة
    const overlayHtml = renderToStaticMarkup(
      createElement(SessionClosingOverlay, { secondsLeft: 3 })
    );
    assert.ok(overlayHtml.includes(SESSION_CLOSING_TITLE));
    assert.ok(!overlayHtml.includes('طلب النادل'));
  });
});

describe('مراجعة ثغرات التحقق قبل النشر — عدم اختلاق حالة open وتوحيد حالات إغلاق الجلسة', () => {
  it('1. وجود invoice_id دون status صريح لا يؤكد أن الفاتورة مفتوحة', () => {
    assert.deepEqual(classifySharedInvoiceClosure({ invoice_id: 'inv-only-id' }), {
      closureReason: null,
      confirmedOpen: false,
    });
    assert.deepEqual(classifySharedInvoiceClosure({ invoice: { id: 'inv-nested' } }), {
      closureReason: null,
      confirmedOpen: false,
    });
    assert.deepEqual(
      classifySharedInvoiceClosure({ invoice_id: 'inv-ok', status: 'open' }),
      { closureReason: null, confirmedOpen: true }
    );
    assert.deepEqual(
      classifySharedInvoiceClosure({ invoice_id: 'inv-ok', status: 'active' }),
      { closureReason: null, confirmedOpen: true }
    );
    assert.deepEqual(
      classifySharedInvoiceClosure({ invoice_id: 'inv-ok', status: 'bill_requested' }),
      { closureReason: null, confirmedOpen: true }
    );
  });

  it('2. استجابة فاتورة null أو فارغة أو ناقصة تظل غير مؤكدة', () => {
    for (const payload of [null, undefined, {}, { items: [] }, { invoice: {} }]) {
      assert.deepEqual(classifySharedInvoiceClosure(payload), {
        closureReason: null,
        confirmedOpen: false,
      });
    }
  });

  it('3. fetchSharedInvoice ترجع null عند نتيجة غير مؤكدة ولا تختلق فاتورة بحالة open', async () => {
    for (const payload of [null, {}, { invoice_id: 'inv-no-status' }, { invoice: { status: 'closed' } }]) {
      const result = await fetchSharedInvoice('sess-1', async () => ({
        data: payload,
        error: null,
      }));
      assert.equal(result, null);
    }

    const openResult = await fetchSharedInvoice('sess-1', async () => ({
      data: { invoice_id: 'inv-open', status: 'open', approved_total: 50, pending_total: 0 },
      error: null,
    }));
    assert.equal(openResult?.invoiceId, 'inv-open');
    assert.equal(openResult?.status, 'open');
  });

  it('4. توحيد حالات إغلاق الجلسة الأربع: closed / ended / expired / revoked', async () => {
    for (const status of ['closed', 'ended', 'expired', 'revoked']) {
      assert.equal(isSessionStatusClosed({ sessionStatus: status }), true);
      assert.equal(isSessionStatusClosed({ sessionStatus: status.toUpperCase() }), true);

      const outcome = await checkActiveSessionClosure('sess-1', 'qr_1', 'uid-1', {
        rpc: async () => ({
          data: {
            restaurant_id: 'r1',
            table: { id: 't1', number: '1', service_status: 'open' },
            session: { id: 'sess-1', status },
          },
          error: null,
        }),
      });
      assert.equal(outcome, 'session_closed');
    }

    assert.equal(isSessionStatusClosed({ sessionStatus: 'open' }), false);
    assert.equal(isSessionStatusClosed({ sessionStatus: undefined }), false);
  });

  it('5. استجابة restore تحتوي session دون status تُرجع unconfirmed ولا تختلق open', async () => {
    const mapped = mapRpcSessionResponse(
      {
        restaurant_id: 'r1',
        table: { id: 't1', number: '1', service_status: 'open' },
        session: { id: 'sess-no-status' },
      },
      'uid-1',
      'qr_1'
    );
    assert.equal(mapped?.sessionStatus, undefined);
    assert.equal(mapped?.status, '');

    const outcome = await checkActiveSessionClosure('sess-no-status', 'qr_1', 'uid-1', {
      rpc: async () => ({
        data: {
          restaurant_id: 'r1',
          table: { id: 't1', number: '1', service_status: 'open' },
          session: { id: 'sess-no-status' },
        },
        error: null,
      }),
    });
    assert.equal(outcome, 'unconfirmed');
  });

  it('6. استجابة restore تحتوي حالة open صريحة تُرجع open', async () => {
    const outcome = await checkActiveSessionClosure('sess-open', 'qr_1', 'uid-1', {
      rpc: async () => ({
        data: {
          restaurant_id: 'r1',
          table: { id: 't1', number: '1', service_status: 'open' },
          session: { id: 'sess-open', status: 'open' },
        },
        error: null,
      }),
    });
    assert.equal(outcome, 'open');
  });

  it('7. أخطاء الشبكة والصلاحيات وP0001 العام لا تُصنَّف كإغلاق ولا تمسح حالة الجلسة', async () => {
    assert.equal(
      await checkActiveSessionClosure('sess-1', 'qr_1', 'uid-1', {
        rpc: async () => {
          throw new Error('network error');
        },
      }),
      'unconfirmed'
    );
    assert.equal(
      await checkActiveSessionClosure('sess-1', 'qr_1', 'uid-1', {
        rpc: async () => ({
          data: null,
          error: { code: '42501', message: 'permission denied' },
        }),
      }),
      'unconfirmed'
    );
    assert.equal(
      await checkActiveSessionClosure('sess-1', 'qr_1', 'uid-1', {
        rpc: async () => ({
          data: null,
          error: { code: 'P0001', message: 'unknown rpc error' },
        }),
      }),
      'unconfirmed'
    );
  });

  it('8-9. شاشة العدّ التنازلي تظهر قبل التنظيف ولا يُشغَّل join_or_create_table_session_v1 تلقائيًا بعد الإغلاق', async () => {
    const events: string[] = [];
    let now = 1_700_400_000_000;
    const coordinator = createForcedExitCoordinator({
      onCountdownTick: (_r, sec) => events.push(`overlay:${sec}`),
      cleanupRealtime: () => events.push('cleanupRealtime'),
      clearUiState: () => events.push('clearUiState'),
      navigateHome: () => events.push('navigateHome'),
      now: () => now,
      setInterval: () => 1,
      clearInterval: () => undefined,
    });
    coordinator.trigger('session_closed', undefined, now + 3000);
    assert.deepEqual(events, ['overlay:3', 'cleanupRealtime', 'clearUiState']);

    const storage = createMemoryStorage();
    markSessionEnded('qr_blocked_after_close', 'uid-b', 'session_closed', storage, { now });
    const calls: string[] = [];
    const refreshed = await connectTableSession('qr_blocked_after_close', {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-b' }),
        now: () => now + 500,
        rpc: async (fn) => {
          calls.push(fn);
          return { data: null, error: null };
        },
      }),
    });
    assert.deepEqual(calls, []);
    assert.equal(refreshed.errorKind, 'session_closed');
  });
});

describe('دورة حياة جلسة العميل الجديدة عبر get_customer_session_lifecycle_v1 وsession epoch', () => {
  it('1. جلسة مفتوحة وفاتورة مفتوحة وعضوية نشطة تُرجع open', async () => {
    const called: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const result = await fetchCustomerSessionLifecycle('sess-open-1', async (fn, args) => {
      called.push({ fn, args });
      return {
        data: {
          lifecycle_status: 'open',
          session_status: 'open',
          invoice_status: 'open',
          membership_status: 'active',
          table_service_status: 'open',
        },
        error: null,
      };
    });

    assert.deepEqual(called, [
      { fn: 'get_customer_session_lifecycle_v1', args: { p_session_id: 'sess-open-1' } },
    ]);
    assert.equal(result.status, 'open');
    assert.equal(result.lifecycleStatus, 'open');
    assert.equal(result.sessionStatus, 'open');
    assert.equal(result.invoiceStatus, 'open');
    assert.equal(result.membershipStatus, 'active');
    assert.equal(result.tableServiceStatus, 'open');
  });

  it('2. جلسة مغلقة وعضوية revoked تُرجع session_closed', async () => {
    const result = await fetchCustomerSessionLifecycle('sess-closed-1', async () => ({
      data: {
        lifecycle_status: 'session_closed',
        session_status: 'closed',
        invoice_status: 'closed',
        membership_status: 'revoked',
        table_service_status: 'open',
      },
      error: null,
    }));

    assert.equal(result.status, 'session_closed');
    assert.equal(result.lifecycleStatus, 'session_closed');
    assert.equal(result.membershipStatus, 'revoked');
  });

  it('3. فاتورة مغلقة وعضوية revoked تُرجع invoice_closed', async () => {
    const result = await fetchCustomerSessionLifecycle('sess-inv-closed-1', async () => ({
      data: {
        lifecycle_status: 'invoice_closed',
        session_status: 'open',
        invoice_status: 'paid',
        membership_status: 'revoked',
        table_service_status: 'open',
      },
      error: null,
    }));

    assert.equal(result.status, 'invoice_closed');
    assert.equal(result.lifecycleStatus, 'invoice_closed');
    assert.equal(result.membershipStatus, 'revoked');
  });

  it('4. طاولة مغلقة إداريًا بينما الجلسة مفتوحة تُرجع table_closed ولا تُصنَّف كإغلاق جلسة', async () => {
    const result = await fetchCustomerSessionLifecycle('sess-table-closed-1', async () => ({
      data: {
        lifecycle_status: 'open',
        session_status: 'open',
        invoice_status: 'open',
        membership_status: 'active',
        table_service_status: 'closed',
      },
      error: null,
    }));

    assert.equal(result.status, 'table_closed');
    assert.equal(result.lifecycleStatus, 'open');
    assert.equal(result.tableServiceStatus, 'closed');
  });

  it('5. غياب RPC أو 401/403/500 أو استجابة ناقصة أو invoice_missing لا تُصنَّف كإغلاق', async () => {
    const pgrst202 = await fetchCustomerSessionLifecycle('sess-err', async () => ({
      data: null,
      error: { code: 'PGRST202', message: 'Could not find the function' },
    }));
    assert.equal(pgrst202.status, 'unconfirmed');
    assert.equal(pgrst202.errorCode, 'PGRST202');

    const err401 = await fetchCustomerSessionLifecycle('sess-err', async () => ({
      data: null,
      error: { status: 401, message: 'Unauthorized' },
    }));
    assert.equal(err401.status, 'unconfirmed');
    assert.equal(err401.errorCode, '401');

    const err403 = await fetchCustomerSessionLifecycle('sess-err', async () => ({
      data: null,
      error: { status: 403, message: 'Forbidden' },
    }));
    assert.equal(err403.status, 'unconfirmed');
    assert.equal(err403.errorCode, '403');

    const serverErr = await fetchCustomerSessionLifecycle('sess-err', async () => {
      throw new Error('500 Internal Server Error');
    });
    assert.equal(serverErr.status, 'unconfirmed');

    const invoiceMissing = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'invoice_missing',
      session_status: 'open',
    });
    assert.equal(invoiceMissing.status, 'invoice_missing');
    assert.notEqual(invoiceMissing.status, 'open');
    assert.notEqual(invoiceMissing.status, 'session_closed');
    assert.notEqual(invoiceMissing.status, 'invoice_closed');

    assert.equal(parseCustomerSessionLifecycleResponse(null).status, 'unconfirmed');
    assert.equal(parseCustomerSessionLifecycleResponse({}).status, 'unconfirmed');
    assert.equal(
      parseCustomerSessionLifecycleResponse({ lifecycle_status: 'mystery' }).status,
      'unconfirmed'
    );
    assert.equal(
      (await fetchCustomerSessionLifecycle('   ', async () => ({ data: { lifecycle_status: 'open' }, error: null }))).status,
      'unconfirmed'
    );
  });

  it('6. انقطاع الشبكة ثم عودتها عبر online يعيد التحقق ويكتشف الحالة الفعلية', async () => {
    const epoch = createSessionEpochController();
    epoch.beginSession('sess-net-1');
    const results: Array<{ status: string; reason: LifecycleCheckReason }> = [];
    let offline = true;

    const monitor = createLifecycleMonitor({
      epoch,
      fetchLifecycle: async () =>
        offline
          ? { status: 'unconfirmed', errorMessage: 'Failed to fetch' }
          : { status: 'invoice_closed', lifecycleStatus: 'invoice_closed' },
      onResult: (result, reason) => results.push({ status: result.status, reason }),
      setInterval: () => 1,
      clearInterval: () => undefined,
    });

    assert.equal(await monitor.triggerCheck('poll'), 'checked');
    offline = false;
    assert.equal(await monitor.triggerCheck('online'), 'checked');

    assert.deepEqual(results, [
      { status: 'unconfirmed', reason: 'poll' },
      { status: 'invoice_closed', reason: 'online' },
    ]);
  });

  it('7. تحديث الصفحة أثناء العدّ التنازلي يحافظ على نفس exitDeadlineAt دون إعادة ضبطه', async () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_500_000_000;
    const firstMarker = markSessionEnded('qr_keep_deadline', 'uid-1', 'session_closed', storage, {
      now: t0,
    });
    const secondMarker = markSessionEnded('qr_keep_deadline', 'uid-1', 'invoice_closed', storage, {
      now: t0 + 1800,
    });
    assert.ok(firstMarker);
    assert.ok(secondMarker);

    assert.equal(secondMarker.exitDeadlineAt, firstMarker.exitDeadlineAt);
    assert.equal(secondMarker.exitDeadlineAt, t0 + SESSION_EXIT_COUNTDOWN_MS);

    const ticks: number[] = [];
    const coordinator = createForcedExitCoordinator({
      onCountdownTick: (_reason, secondsLeft) => ticks.push(secondsLeft),
      cleanupRealtime: () => undefined,
      clearUiState: () => undefined,
      navigateHome: () => undefined,
      now: () => t0 + 1800,
      setInterval: () => 7,
      clearInterval: () => undefined,
    });
    const triggered = coordinator.trigger(
      'session_closed',
      undefined,
      secondMarker.exitDeadlineAt
    );
    assert.equal(triggered, true);
    assert.deepEqual(ticks, [2]);

    const refreshed = await connectTableSession('qr_keep_deadline', {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-1' }),
        now: () => t0 + 1800,
      }),
    });
    assert.equal(refreshed.errorKind, 'session_closed');
    assert.equal(refreshed.exitDeadlineAt, firstMarker.exitDeadlineAt);
  });

  it('8. انتهاء الموعد exitDeadlineAt أثناء إغلاق الصفحة يحوّل فورًا إلى /q/ دون تشغيل مؤقت', async () => {
    const storage = createMemoryStorage();
    const t0 = 1_700_510_000_000;
    const marker = markSessionEnded('qr_expired_deadline', 'uid-1', 'invoice_closed', storage, {
      now: t0,
    });
    assert.ok(marker);

    let intervalCalls = 0;
    const navigated: string[] = [];
    const coordinator = createForcedExitCoordinator({
      onCountdownTick: () => undefined,
      cleanupRealtime: () => undefined,
      clearUiState: () => undefined,
      navigateHome: (reason) => navigated.push(`${QREZA_HOME_PATH}:${reason}`),
      now: () => t0 + SESSION_EXIT_COUNTDOWN_MS + 50,
      setInterval: () => {
        intervalCalls += 1;
        return 1;
      },
      clearInterval: () => undefined,
    });

    const outcome = coordinator.trigger('invoice_closed', undefined, marker.exitDeadlineAt);
    assert.equal(outcome, true);
    assert.equal(intervalCalls, 0);
    assert.deepEqual(navigated, [`${QREZA_HOME_PATH}:invoice_closed`]);
  });

  it('9. استجابة open متأخرة تصل بعد قفل الإغلاق يتم تجاهلها عبر epoch ولا تلغي الخروج', async () => {
    const epoch = createSessionEpochController();
    epoch.beginSession('sess-race-1');

    let resolveLateOpen!: (value: CustomerSessionLifecycleResult) => void;
    const received: CustomerSessionLifecycleResult[] = [];
    const monitor = createLifecycleMonitor({
      epoch,
      fetchLifecycle: () =>
        new Promise<CustomerSessionLifecycleResult>((resolve) => {
          resolveLateOpen = resolve;
        }),
      onResult: (result) => received.push(result),
      setInterval: () => 1,
      clearInterval: () => undefined,
    });

    const pendingCheck = monitor.triggerCheck('poll');
    assert.equal(monitor.isInFlight(), true);

    epoch.lock();
    assert.equal(epoch.isLocked(), true);

    resolveLateOpen({ status: 'open', lifecycleStatus: 'open' });
    const checkStatus = await pendingCheck;

    assert.equal(checkStatus, 'stale');
    assert.deepEqual(received, []);
    assert.equal(await monitor.triggerCheck('visibility'), 'locked');
  });

  it('10. استجابة refreshMenu متأخرة بعد قفل الجلسة لا تُطبَّق بفضل فحص epoch', async () => {
    const epoch = createSessionEpochController();
    epoch.beginSession('sess-menu-race');
    const menuToken = epoch.capture();
    assert.ok(menuToken);

    epoch.lock();
    const shouldApplyMenu = epoch.isCurrent(menuToken);
    assert.equal(shouldApplyMenu, false);

    let applied = false;
    const decision = await processMenuRefreshDecision({
      previousCategoryCount: 2,
      nextMenu: { categories: [] },
      hasActiveSession: false,
      isVerificationInFlight: false,
      isExitTriggered: () => epoch.isLocked(),
      verifyServerClosure: async () => 'open',
      onApplyMenu: () => {
        applied = true;
      },
      onConfirmClose: () => undefined,
    });
    assert.equal(decision, 'ignored');
    assert.equal(applied, false);

    const liveSrc = readFileSync(
      new URL('../src/components/live/LiveCustomerApp.tsx', import.meta.url),
      'utf8'
    );
    assert.match(liveSrc, /epochControllerRef\.current\.isCurrent\(token\)/);
  });

  it('11. منع تكرار مؤقت العدّ التنازلي ومنع تداخل أكثر من طلب lifecycle واحد', async () => {
    let timerCount = 0;
    const ticks: number[] = [];
    const now = 1_700_520_000_000;
    const coordinator = createForcedExitCoordinator({
      onCountdownTick: (_r, s) => ticks.push(s),
      cleanupRealtime: () => undefined,
      clearUiState: () => undefined,
      navigateHome: () => undefined,
      now: () => now,
      setInterval: () => {
        timerCount += 1;
        return timerCount;
      },
      clearInterval: () => undefined,
    });
    assert.equal(coordinator.trigger('session_closed', undefined, now + 3000), true);
    assert.equal(coordinator.trigger('invoice_closed', undefined, now + 5000), false);
    assert.equal(timerCount, 1);
    assert.deepEqual(ticks, [3]);

    const epoch = createSessionEpochController();
    epoch.beginSession('sess-single-flight');
    let release!: (value: CustomerSessionLifecycleResult) => void;
    let fetchCount = 0;
    let monitorIntervals = 0;
    const monitor = createLifecycleMonitor({
      epoch,
      intervalMs: LIFECYCLE_POLL_INTERVAL_MS,
      fetchLifecycle: () => {
        fetchCount += 1;
        return new Promise<CustomerSessionLifecycleResult>((resolve) => {
          release = resolve;
        });
      },
      onResult: () => undefined,
      setInterval: (_fn, ms) => {
        assert.equal(ms, 3000);
        monitorIntervals += 1;
        return monitorIntervals;
      },
      clearInterval: () => undefined,
    });

    monitor.start();
    monitor.start();
    assert.equal(monitorIntervals, 1);

    const first = monitor.triggerCheck('poll');
    const second = await monitor.triggerCheck('realtime');
    assert.equal(second, 'in_flight');
    assert.equal(fetchCount, 1);

    release({ status: 'open', lifecycleStatus: 'open' });
    assert.equal(await first, 'checked');
    assert.equal(monitor.isInFlight(), false);
    monitor.stop();
    assert.equal(monitor.isRunning(), false);
  });

  it('12. لا إنشاء تلقائي لجلسة عبر join_or_create_table_session_v1 بعد Refresh مع وجود علامة إغلاق', async () => {
    const storage = createMemoryStorage();
    const now = 1_700_530_000_000;
    markSessionEnded('qr_no_recreate', 'uid-closed', 'invoice_closed', storage, { now });

    const rpcCalls: string[] = [];
    const result = await connectTableSession('qr_no_recreate', {
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-closed' }),
        now: () => now + 1000,
        rpc: async (fn) => {
          rpcCalls.push(fn);
          return { data: null, error: { message: 'Failed to fetch' } };
        },
      }),
    });

    assert.equal(rpcCalls.includes('join_or_create_table_session_v1'), false);
    assert.equal(result.errorKind, 'invoice_closed');
    assert.equal(result.isClosed, false);
    assert.equal(result.session, null);
    assert.equal(result.exitDeadlineAt, now + SESSION_EXIT_COUNTDOWN_MS);
    assert.ok(loadEndedSessionMarker('qr_no_recreate', 'uid-closed', storage));
  });

  it('13. مسح QR فعلي جديد بالكاميرا يسمح بمحاولة الانضمام ويمسح علامة الانتهاء فقط بعد فتح مؤكد', async () => {
    const storage = createMemoryStorage();
    const now = 1_700_540_000_000;
    markSessionEnded('qr_fresh_scan', 'uid-1', 'session_closed', storage, { now });

    const freshSignal = createCameraScanSignal('qr_fresh_scan');
    const failedScanJoin = await connectTableSession('qr_fresh_scan', {
      freshScanSignal: freshSignal,
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-1' }),
        now: () => now + 5000,
        rpc: async () => ({ data: null, error: { message: 'Network error' } }),
      }),
    });
    assert.equal(failedScanJoin.session, null);
    assert.ok(failedScanJoin.error);
    assert.ok(loadEndedSessionMarker('qr_fresh_scan', 'uid-1', storage));

    const calledFns: string[] = [];
    const secondSignal = createCameraScanSignal('qr_fresh_scan');
    const okScanJoin = await connectTableSession('qr_fresh_scan', {
      freshScanSignal: secondSignal,
      deps: makeBaseDeps({
        storage,
        ensureAuth: async () => ({ authUid: 'uid-1' }),
        now: () => now + 8000,
        rpc: async (fn) => {
          calledFns.push(fn);
          if (fn === 'join_or_create_table_session_v1') {
            return {
              data: {
                restaurant_id: 'r1',
                table: { id: 't1', number: '4', service_status: 'open' },
                session: { id: 'sess-new-after-scan', status: 'open' },
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      }),
    });
    assert.deepEqual(calledFns, ['join_or_create_table_session_v1']);
    assert.equal(okScanJoin.error, null);
    assert.equal(okScanJoin.session?.sessionId, 'sess-new-after-scan');
    assert.equal(loadEndedSessionMarker('qr_fresh_scan', 'uid-1', storage), null);
  });

  it('14. حظر الطلبات والتفاعلات أثناء التجميد أو بعد تأكيد الإغلاق مع بقاء Realtime مساعدًا فقط', () => {
    const liveSrc = readFileSync(
      new URL('../src/components/live/LiveCustomerApp.tsx', import.meta.url),
      'utf8'
    );

    assert.equal(LIFECYCLE_POLL_INTERVAL_MS, 3000);
    assert.equal(
      LIFECYCLE_VERIFYING_USER_MESSAGE,
      'جارٍ التحقق من حالة الطاولة، يرجى الانتظار'
    );
    assert.ok(LIFECYCLE_INVOICE_MISSING_USER_MESSAGE.includes('الفاتورة'));

    assert.match(liveSrc, /createLifecycleMonitor\(/);
    assert.match(liveSrc, /createSessionEpochController\(/);
    assert.match(liveSrc, /isInteractionLockedRef\.current\s*=\s*true/);
    assert.match(liveSrc, /epochControllerRef\.current\.lock\(\)/);
    assert.match(liveSrc, /lifecycleMonitorRef\.current\?\.stop\(\)/);
    assert.match(liveSrc, /triggerCheck\('online'\)/);
    assert.match(liveSrc, /triggerCheck\('visibility'\)/);
    assert.match(liveSrc, /triggerCheck\('realtime'\)/);

    const blockCallCount = (liveSrc.match(/blockIfFrozenOrLocked\(\)/g) ?? []).length;
    assert.ok(
      blockCallCount >= 10,
      `Expected blockIfFrozenOrLocked() across all interactive handlers, found ${blockCallCount}`
    );

    assert.match(liveSrc, /lifecycleFreeze\.message/);
    assert.match(liveSrc, /<SessionClosingOverlay secondsLeft=\{closingState\.secondsLeft\} \/>/);
    assert.doesNotMatch(liveSrc, /fetchSharedInvoice\(/);
  });

  it('15. استجابة lifecycle_status=open المتعارضة مع session/invoice/membership المغلقة تُرجع unconfirmed', () => {
    const revokedMember = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      session_status: 'open',
      invoice_status: 'open',
      membership_status: 'revoked',
      table_service_status: 'open',
    });
    assert.equal(revokedMember.status, 'unconfirmed');

    const closedInvoice = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      session_status: 'open',
      invoice_status: 'paid',
      membership_status: 'active',
      table_service_status: 'open',
    });
    assert.equal(closedInvoice.status, 'unconfirmed');

    const closedSession = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      session_status: 'revoked',
      invoice_status: 'open',
      membership_status: 'active',
      table_service_status: 'open',
    });
    assert.equal(closedSession.status, 'unconfirmed');
  });

  it('16. شاشة الإغلاق SessionClosingOverlay تعرض العد التنازلي 3 -> 2 -> 1 ثم تحوّل إلى /q/ وتستكمل المتبقي بعد Refresh', () => {
    const storage = createMemoryStorage();
    let now = 1_700_600_000_000;
    const marker = markSessionEnded('qr_overlay_flow', 'uid-1', 'session_closed', storage, {
      now,
    });
    assert.ok(marker?.exitDeadlineAt);

    let tickCb: (() => void) | null = null;
    const renderedTicks: Array<{ sec: 1 | 2 | 3; html: string }> = [];
    const navigated: string[] = [];

    const firstCoordinator = createForcedExitCoordinator({
      onCountdownTick: (_reason, sec) => {
        const html = renderToStaticMarkup(createElement(SessionClosingOverlay, { secondsLeft: sec }));
        renderedTicks.push({ sec, html });
      },
      cleanupRealtime: () => undefined,
      clearUiState: () => undefined,
      navigateHome: () => navigated.push(QREZA_HOME_PATH),
      now: () => now,
      setInterval: (fn) => {
        tickCb = fn;
        return 1;
      },
      clearInterval: () => {
        tickCb = null;
      },
    });

    assert.equal(firstCoordinator.trigger('session_closed', undefined, marker.exitDeadlineAt), true);
    assert.equal(renderedTicks.length, 1);
    assert.equal(renderedTicks[0].sec, 3);
    assert.ok(renderedTicks[0].html.includes(SESSION_CLOSING_TITLE));
    assert.ok(renderedTicks[0].html.includes(getSessionClosingSubtitle(3)));

    // محاكاة مرور 1.2 ثانية ثم تحديث الصفحة قبل انتهاء العد
    now += 1200;
    const resumedTicks: number[] = [];
    const resumedCoordinator = createForcedExitCoordinator({
      onCountdownTick: (_reason, sec) => resumedTicks.push(sec),
      cleanupRealtime: () => undefined,
      clearUiState: () => undefined,
      navigateHome: () => navigated.push(QREZA_HOME_PATH),
      now: () => now,
      setInterval: (fn) => {
        tickCb = fn;
        return 2;
      },
      clearInterval: () => {
        tickCb = null;
      },
    });

    assert.equal(
      resumedCoordinator.trigger('session_closed', undefined, marker.exitDeadlineAt),
      true
    );
    assert.deepEqual(resumedTicks, [2]);

    // محاكاة مرور ثانية إضافية ثم الانتهاء الكامل
    now += 1000;
    assert.ok(tickCb);
    (tickCb as () => void)();
    assert.deepEqual(resumedTicks, [2, 1]);
    assert.equal(navigated.length, 0);

    now += 900;
    assert.ok(tickCb);
    (tickCb as () => void)();
    assert.deepEqual(navigated, [QREZA_HOME_PATH]);
  });

  it('17. فقد أي حقل أساسي بصورة منفصلة مع lifecycle_status=open ينتج unconfirmed', () => {
    const missingSession = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      invoice_status: 'open',
      membership_status: 'active',
      table_service_status: 'open',
    });
    assert.equal(missingSession.status, 'unconfirmed');

    const missingInvoice = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      session_status: 'open',
      membership_status: 'active',
      table_service_status: 'open',
    });
    assert.equal(missingInvoice.status, 'unconfirmed');

    const missingMembership = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      session_status: 'open',
      invoice_status: 'open',
      table_service_status: 'open',
    });
    assert.equal(missingMembership.status, 'unconfirmed');

    const missingTableStatus = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      session_status: 'open',
      invoice_status: 'open',
      membership_status: 'active',
    });
    assert.equal(missingTableStatus.status, 'unconfirmed');
  });

  it('18. قيم null والفارغة وغير المعروفة لأي حقل أساسي أو table_service_status تنتج unconfirmed', () => {
    const cases: unknown[] = [
      { lifecycle_status: 'open', session_status: null, invoice_status: 'open', membership_status: 'active', table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: '', invoice_status: 'open', membership_status: 'active', table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: '   ', invoice_status: 'open', membership_status: 'active', table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: 'pending', invoice_status: 'open', membership_status: 'active', table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: 'open', invoice_status: null, membership_status: 'active', table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: 'open', invoice_status: '', membership_status: 'active', table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: 'open', invoice_status: 'bill_requested', membership_status: 'active', table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: 'open', invoice_status: 'open', membership_status: null, table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: 'open', invoice_status: 'open', membership_status: '', table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: 'open', invoice_status: 'open', membership_status: 'open', table_service_status: 'open' },
      { lifecycle_status: 'open', session_status: 'open', invoice_status: 'open', membership_status: 'active', table_service_status: null },
      { lifecycle_status: 'open', session_status: 'open', invoice_status: 'open', membership_status: 'active', table_service_status: '' },
      { lifecycle_status: 'open', session_status: 'open', invoice_status: 'open', membership_status: 'active', table_service_status: 'maintenance' },
    ];

    for (const payload of cases) {
      assert.equal(
        parseCustomerSessionLifecycleResponse(payload).status,
        'unconfirmed',
        `Expected unconfirmed for ${JSON.stringify(payload)}`
      );
    }
  });

  it('19. جميع حالات الإغلاق الصريحة الثماني تعارض lifecycle_status=open وتنتج unconfirmed', () => {
    const closedStates = [
      'closed',
      'ended',
      'expired',
      'revoked',
      'paid',
      'settled',
      'finalized',
      'inactive',
    ];

    for (const state of closedStates) {
      assert.equal(
        parseCustomerSessionLifecycleResponse({
          lifecycle_status: 'open',
          session_status: state,
          invoice_status: 'open',
          membership_status: 'active',
          table_service_status: 'open',
        }).status,
        'unconfirmed',
        `Expected unconfirmed for session_status=${state}`
      );
      assert.equal(
        parseCustomerSessionLifecycleResponse({
          lifecycle_status: 'open',
          session_status: 'open',
          invoice_status: state,
          membership_status: 'active',
          table_service_status: 'open',
        }).status,
        'unconfirmed',
        `Expected unconfirmed for invoice_status=${state}`
      );
      assert.equal(
        parseCustomerSessionLifecycleResponse({
          lifecycle_status: 'open',
          session_status: 'open',
          invoice_status: 'open',
          membership_status: state,
          table_service_status: 'open',
        }).status,
        'unconfirmed',
        `Expected unconfirmed for membership_status=${state}`
      );
    }
  });

  it('20. فحص table_service_status يتم بعد التحقق الأساسي: طاولة closed مع نقص/تعارض تُرجع unconfirmed ومع فتح مكتمل تُرجع table_closed', () => {
    const validTableClosed = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      session_status: 'open',
      invoice_status: 'open',
      membership_status: 'active',
      table_service_status: 'closed',
    });
    assert.equal(validTableClosed.status, 'table_closed');

    const missingInvoiceTableClosed = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      session_status: 'open',
      membership_status: 'active',
      table_service_status: 'closed',
    });
    assert.equal(missingInvoiceTableClosed.status, 'unconfirmed');

    const revokedMemberTableClosed = parseCustomerSessionLifecycleResponse({
      lifecycle_status: 'open',
      session_status: 'open',
      invoice_status: 'open',
      membership_status: 'revoked',
      table_service_status: 'closed',
    });
    assert.equal(revokedMemberTableClosed.status, 'unconfirmed');
  });

  it('21. التجميد الابتدائي يبدأ بحالة unconfirmed قبل أول استجابة lifecycle ولا يُرفع إلا عند تأكيد open صحيح', async () => {
    let currentFreeze = createInitialLifecycleFreezeState();
    assert.equal(currentFreeze.status, 'unconfirmed');
    assert.equal(currentFreeze.message, LIFECYCLE_VERIFYING_USER_MESSAGE);

    // unconfirmed يبقي التجميد
    const afterUnconfirmed = resolveLifecycleFreezeUpdate({ status: 'unconfirmed' });
    assert.ok(afterUnconfirmed);
    assert.equal(afterUnconfirmed.status, 'unconfirmed');
    assert.equal(afterUnconfirmed.message, LIFECYCLE_VERIFYING_USER_MESSAGE);

    // invoice_missing يبقي التجميد برسالة الفاتورة
    const afterInvoiceMissing = resolveLifecycleFreezeUpdate({
      status: 'invoice_missing',
      lifecycleStatus: 'invoice_missing',
    });
    assert.ok(afterInvoiceMissing);
    assert.equal(afterInvoiceMissing.status, 'invoice_missing');
    assert.equal(afterInvoiceMissing.message, LIFECYCLE_INVOICE_MISSING_USER_MESSAGE);

    // استجابة open ناقصة لا ترفع التجميد لأنها تُحلَّل كـ unconfirmed
    const partialOpen = await fetchCustomerSessionLifecycle('sess-init', async () => ({
      data: {
        lifecycle_status: 'open',
        session_status: 'open',
      },
      error: null,
    }));
    assert.equal(partialOpen.status, 'unconfirmed');
    assert.ok(resolveLifecycleFreezeUpdate(partialOpen));

    // استجابة open مكتملة وصحيحة فقط هي التي ترفع التجميد
    const confirmedOpen = await fetchCustomerSessionLifecycle('sess-init', async () => ({
      data: {
        lifecycle_status: 'open',
        session_status: 'open',
        invoice_status: 'open',
        membership_status: 'active',
        table_service_status: 'open',
      },
      error: null,
    }));
    assert.equal(confirmedOpen.status, 'open');
    assert.equal(resolveLifecycleFreezeUpdate(confirmedOpen), null);
  });

  it('22. LiveCustomerApp يفعّل التجميد قبل setSession/ready ويمنع الطلب والنادل والفاتورة قبل أول تأكيد open', () => {
    const liveSrc = readFileSync(
      new URL('../src/components/live/LiveCustomerApp.tsx', import.meta.url),
      'utf8'
    );

    const initialFreezeIdx = liveSrc.indexOf('createInitialLifecycleFreezeState()');
    const freezeRefSetIdx = liveSrc.indexOf('lifecycleFreezeRef.current = initialFreeze');
    const freezeStateSetIdx = liveSrc.indexOf('setLifecycleFreeze(initialFreeze)');
    const setSessionIdx = liveSrc.indexOf('setSession(active)');
    const setReadyIdx = liveSrc.indexOf("setBootState('ready')");

    assert.ok(initialFreezeIdx > -1, 'Missing createInitialLifecycleFreezeState() in bootstrap');
    assert.ok(freezeRefSetIdx > initialFreezeIdx && freezeRefSetIdx < setSessionIdx);
    assert.ok(freezeStateSetIdx > initialFreezeIdx && freezeStateSetIdx < setReadyIdx);
    assert.ok(setSessionIdx < setReadyIdx);

    assert.match(liveSrc, /resolveLifecycleFreezeUpdate\(result\)/);

    const billOpenBlockCount = (liveSrc.match(/onOpenBill=\{\(\) => \{\s*if \(blockIfFrozenOrLocked\(\)\) return;/g) ?? []).length;
    assert.equal(billOpenBlockCount, 2, 'Both LiveTableActionBar and LiveOrderStatusModal onOpenBill must be guarded');
    assert.match(liveSrc, /handleConfirmSendOrder[\s\S]{0,120}blockIfFrozenOrLocked\(\)/);
    assert.match(liveSrc, /handleOpenWaiter[\s\S]{0,120}blockIfFrozenOrLocked\(\)/);
    assert.match(liveSrc, /handleConfirmWaiterCall[\s\S]{0,120}blockIfFrozenOrLocked\(\)/);
    assert.match(liveSrc, /handleConfirmBillRequest[\s\S]{0,120}blockIfFrozenOrLocked\(\)/);
  });
});




