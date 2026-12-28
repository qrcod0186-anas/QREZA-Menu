import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InvalidTableScreen } from '../src/components/InvalidTableScreen.tsx';
import {
  classifyExplicitSessionClosedError,
  clearDeviceQrTrace,
  clearEndedSessionMarker,
  connectTableSession,
  createCameraScanSignal,
  getDeviceQrTraceKey,
  getEndedSessionMarkerKey,
  IDENTITY_CHANGED_USER_MESSAGE,
  isExplicitTableClosedError,
  isValidFreshQrScanSignal,
  loadDeviceQrTrace,
  loadEndedSessionMarker,
  mapRpcSessionResponse,
  markSessionEnded,
  RESTORE_UNCONFIRMED_USER_MESSAGE,
  saveDeviceQrTrace,
  TABLE_CLOSED_USER_MESSAGE,
  type ConnectSessionDependencies,
  type FreshQrScanSignal,
  type SessionStorageLike,
} from '../src/services/sessionService.ts';
import { classifyRealtimeSessionEvent } from '../src/services/realtimeService.ts';
import {
  extractRpcErrorFromUnknown,
  mapSharedInvoiceResponse,
  RpcCallError,
} from '../src/services/orderRpcService.ts';
import {
  createForcedExitCoordinator,
  getForcedRedirectReason,
  QREZA_HOME_PATH,
  SESSION_ENDED_REDIRECT_MESSAGE,
} from '../src/utils/sessionExit.ts';
import { resolveQrFromLocation } from '../src/utils/tableResolver.ts';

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

    // 1ب) التحقق من أن '/' هي الصفحة الرئيسية الفعلية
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

  it('7-8. منسق التحويل الإجباري يلغي اشتراكات Realtime ويفرغ الواجهة قبل التحويل، ويمنع التحويل المتكرر', () => {
    const events: string[] = [];
    const coordinator = createForcedExitCoordinator({
      cleanupRealtime: () => events.push('cleanupRealtime'),
      clearUiState: () => events.push('clearUiState'),
      navigateHome: (reason, message) => {
        events.push(`navigateHome:${reason}`);
        assert.equal(message, SESSION_ENDED_REDIRECT_MESSAGE);
      },
    });

    assert.equal(coordinator.hasTriggered(), false);
    assert.equal(coordinator.trigger('session_closed'), true);
    assert.equal(coordinator.hasTriggered(), true);

    // استدعاءات إضافية متزامنة (مثل Realtime + refreshInvoice + bootstrap) لا تكرر التحويل
    assert.equal(coordinator.trigger('invoice_closed'), false);
    assert.equal(coordinator.trigger('session_closed'), false);

    assert.deepEqual(events, [
      'cleanupRealtime',
      'clearUiState',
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

