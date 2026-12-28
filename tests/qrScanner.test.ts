import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isCameraScanningSupported,
  isTorchSupported,
  mapCameraError,
  QrScanLock,
  stopMediaStream,
} from '../src/utils/qrScanner.ts';
import {
  buildInternalQrPath,
  extractQrezaQrToken,
  resolveQrFromLocation,
} from '../src/utils/tableResolver.ts';
import { connectTableSession } from '../src/services/sessionService.ts';

describe('extractQrezaQrToken — التحقق من رموز QR وبناء المسار الداخلي', () => {
  it('يقبل رمز QREZA الخام ويوجه إلى /q/{token}', () => {
    const res = extractQrezaQrToken('table_5_tok_abc123');
    assert.deepEqual(res, {
      ok: true,
      token: 'table_5_tok_abc123',
      path: '/q/table_5_tok_abc123',
    });
  });

  it('يقبل المسار الداخلي /q/{token}', () => {
    const res = extractQrezaQrToken('/q/qr_card_99/?utm=test');
    assert.deepEqual(res, {
      ok: true,
      token: 'qr_card_99',
      path: '/q/qr_card_99',
    });
  });

  it('يقبل رابط QREZA Visitor ويستخرج الرمز إلى المسار الداخلي /q/{token} فقط', () => {
    const res = extractQrezaQrToken('https://visitor.qreza.com/q/card_5_xyz/', {
      currentHostname: 'menu.example.com',
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.token, 'card_5_xyz');
      assert.equal(res.path, '/q/card_5_xyz');
      assert.ok(res.path.startsWith('/q/'));
      assert.ok(!res.path.includes('visitor.qreza.com'));
    }
  });

  it('يقبل رابط بنفس نطاق التطبيق الحالي بمسار /q/{token}', () => {
    const res = extractQrezaQrToken('https://menu.example.com/q/same_origin_tok', {
      currentHostname: 'menu.example.com',
    });
    assert.deepEqual(res, {
      ok: true,
      token: 'same_origin_tok',
      path: '/q/same_origin_tok',
    });
  });

  it('يرفض الروابط الخارجية العشوائية والمخططات غير الآمنة والرموز غير الصالحة', () => {
    const badInputs = [
      '',
      '   ',
      'https://evil.com/q/fake_tok',
      'https://google.com',
      'https://visitor.qreza.com/about',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'tel:+201000000000',
      'WIFI:S:Cafe;T:WPA;P:1234;;',
      '/q/..',
      '/q/a%2Fb',
      'ab',
      'hello world',
    ];

    for (const input of badInputs) {
      const res = extractQrezaQrToken(input, {
        currentHostname: 'menu.example.com',
      });
      assert.equal(res.ok, false, `Expected rejection for: ${input}`);
    }
  });

  it('يتوافق بالكامل مع resolveQrFromLocation ولا يتجاوز تحقق Supabase', async () => {
    const extracted = extractQrezaQrToken('https://qreza-visitor.app/q/tbl5_live_tok', {
      currentHostname: 'qreza-menu.app',
    });
    assert.equal(extracted.ok, true);
    if (!extracted.ok) return;

    assert.equal(extracted.path, buildInternalQrPath('tbl5_live_tok'));

    const resolved = resolveQrFromLocation(extracted.path, '');
    assert.equal(resolved.mode, 'live');
    assert.equal(resolved.qrPayload, 'tbl5_live_tok');
    assert.equal(resolved.reason, null);

    // التحقق أن التوجيه للرمز يمر فعليًا عبر Auth وRPC الخادم
    const called: string[] = [];
    const sessionRes = await connectTableSession(resolved.qrPayload!, {
      deps: {
        ensureAuth: async () => {
          called.push('auth');
          return { authUid: 'anon-99' };
        },
        syncRealtime: async () => {
          called.push('realtime');
        },
        rpc: async (fn, args) => {
          called.push(`${fn}:${String(args.p_qr_payload)}`);
          return { data: null, error: { code: 'P0001', message: 'invalid qr' } };
        },
      },
    });

    assert.deepEqual(called, [
      'auth',
      'realtime',
      'join_or_create_table_session_v1:tbl5_live_tok',
    ]);
    assert.equal(sessionRes.session, null);
    assert.equal(sessionRes.isClosed, false);
  });
});

describe('qrScanner — إدارة الكاميرا ومنع المسح المكرر', () => {
  it('يفحص دعم المتصفح لواجهة getUserMedia', () => {
    assert.equal(isCameraScanningSupported(undefined), false);
    assert.equal(isCameraScanningSupported({}), false);
    assert.equal(
      isCameraScanningSupported({ mediaDevices: { getUserMedia: () => Promise.resolve() } }),
      true
    );
  });

  it('يصنف رفض إذن الكاميرا وعدم وجود كاميرا وانشغالها برسائل واضحة', () => {
    assert.equal(mapCameraError({ name: 'NotAllowedError' }).kind, 'permission_denied');
    assert.equal(mapCameraError({ name: 'PermissionDeniedError' }).kind, 'permission_denied');
    assert.equal(mapCameraError({ name: 'NotFoundError' }).kind, 'no_camera');
    assert.equal(mapCameraError({ name: 'NotReadableError' }).kind, 'camera_busy');
    assert.equal(mapCameraError(new Error('boom')).kind, 'unknown');
  });

  it('يوقف جميع MediaStream tracks حتى لو رمى أحدها خطأ أثناء الإيقاف', () => {
    let stopped1 = false;
    let stopped2 = false;
    stopMediaStream({
      getTracks: () => [
        {
          stop: () => {
            stopped1 = true;
            throw new Error('track stop error');
          },
        },
        {
          stop: () => {
            stopped2 = true;
          },
        },
      ],
    });
    assert.equal(stopped1, true);
    assert.equal(stopped2, true);
  });

  it('يمنع معالجة رمز QR أكثر من مرة ويكبح تكرار أخطاء الإطارات غير الصالحة', () => {
    const lock = new QrScanLock();
    assert.equal(lock.tryAcquireSuccessLock(), true);
    assert.equal(lock.tryAcquireSuccessLock(), false);
    assert.equal(lock.shouldReportInvalid('https://evil.com', 5000), false);

    lock.reset();
    assert.equal(lock.shouldReportInvalid('https://evil.com', 1000, 1500), true);
    assert.equal(lock.shouldReportInvalid('https://evil.com', 1200, 1500), false);
    assert.equal(lock.shouldReportInvalid('https://evil.com', 3000, 1500), true);
  });

  it('لا يفترض دعم الفلاش (Torch) إلا إذا أعادت getCapabilities torch: true', () => {
    assert.equal(isTorchSupported(null), false);
    assert.equal(
      isTorchSupported({ getCapabilities: () => ({}) } as unknown as MediaStreamTrack),
      false
    );
    assert.equal(
      isTorchSupported({ getCapabilities: () => ({ torch: false }) } as unknown as MediaStreamTrack),
      false
    );
    assert.equal(
      isTorchSupported({ getCapabilities: () => ({ torch: true }) } as unknown as MediaStreamTrack),
      true
    );
  });
});
