import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  connectTableSession,
  isExplicitTableClosedError,
  mapRpcSessionResponse,
  TABLE_CLOSED_USER_MESSAGE,
  type ConnectSessionDependencies,
  type SessionStorageLike,
} from '../src/services/sessionService.ts';
import { classifyRealtimeSessionEvent } from '../src/services/realtimeService.ts';
import { mapSharedInvoiceResponse } from '../src/services/orderRpcService.ts';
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
    const result = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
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
  });

  it('2-5. أخطاء RPC العامة ("connection closed", "card inactive", "menu item archived", "token ended") لا تُصنف كإغلاق طاولة', async () => {
    const nonClosedMessages = [
      'connection closed',
      'card inactive',
      'menu item archived',
      'token ended',
    ];

    for (const msg of nonClosedMessages) {
      const result = await connectTableSession('qr_tok_5', {
        deps: makeBaseDeps({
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
    }
  });

  it('6. خطأ RPC صريح بإغلاق الطاولة إداريًا يُصنف table_closed مع رسالة «الطاولة مغلقة حاليًا»', async () => {
    const result = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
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
  });

  it('7. جلسة قديمة مغلقة في restore_session_customer_v1 تمسح session_hint وتستدعي join_or_create_table_session_v1', async () => {
    const storage = createMemoryStorage();
    const qrPayload = 'qr_tok_table_5';
    const hintKey = `qreza_menu_session_hint_${encodeURIComponent(qrPayload)}`;
    storage.setItem(
      hintKey,
      JSON.stringify({
        sessionId: 'old-closed-session',
        qrPayload,
        authUid: 'anon-uid-1',
      })
    );

    const calledRpcs: string[] = [];
    const result = await connectTableSession(qrPayload, {
      deps: makeBaseDeps({
        storage,
        rpc: async (fn) => {
          calledRpcs.push(fn);
          if (fn === 'restore_session_customer_v1') {
            return {
              data: {
                session: { id: 'old-closed-session', status: 'CLOSED' },
                table: { id: 'table-5', number: '5', service_status: 'OPEN' },
                restaurant_id: 'rest-1',
              },
              error: null,
            };
          }
          if (fn === 'join_or_create_table_session_v1') {
            return {
              data: {
                session: { id: 'new-open-session', status: 'OPEN' },
                table: { id: 'table-5', number: '5', service_status: 'OPEN' },
                invoice: { id: 'inv-new', status: 'OPEN' },
                restaurant_id: 'rest-1',
              },
              error: null,
            };
          }
          return { data: null, error: null };
        },
      }),
    });

    assert.deepEqual(calledRpcs, [
      'restore_session_customer_v1',
      'join_or_create_table_session_v1',
    ]);
    assert.equal(result.isClosed, false);
    assert.equal(result.session?.sessionId, 'new-open-session');
    assert.equal(result.session?.tableServiceStatus, 'open');
    assert.equal(result.session?.sessionStatus, 'open');
    // تم استبدال التلميح القديم بالجديد
    const savedHint = JSON.parse(storage.getItem(hintKey) ?? '{}') as {
      sessionId?: string;
    };
    assert.equal(savedHint.sessionId, 'new-open-session');
  });

  it('8. استجابة RPC متداخلة تفصل tableServiceStatus عن sessionStatus وعن invoiceStatus وتطبّع الأحرف', () => {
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

  it('8b. join يُرجع جلسة مغلقة بينما الطاولة مفتوحة إداريًا -> session_closed وليس table_closed', async () => {
    const result = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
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
  });

  it('8c. join يُرجع table.service_status = closed -> table_closed صريح', async () => {
    const result = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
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
  });

  it('9. فشل الشبكة أو استجابة ناقصة أو تعذر syncRealtime لا ينشئ جلسة محلية بديلة ولا يُظهر إغلاق طاولة', async () => {
    const networkFailure = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        rpc: async () => {
          throw new Error('fetch failed: connection closed');
        },
      }),
    });
    assert.equal(networkFailure.session, null);
    assert.equal(networkFailure.isClosed, false);
    assert.equal(networkFailure.errorKind, 'network');
    assert.notEqual(networkFailure.error, TABLE_CLOSED_USER_MESSAGE);

    const incompleteResponse = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
        rpc: async () => ({ data: { ok: true }, error: null }),
      }),
    });
    assert.equal(incompleteResponse.session, null);
    assert.equal(incompleteResponse.isClosed, false);
    assert.equal(incompleteResponse.errorKind, 'invalid_response');

    const realtimeWarnButJoinOk = await connectTableSession('qr_tok_5', {
      deps: makeBaseDeps({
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
