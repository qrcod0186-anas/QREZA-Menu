import { RESTAURANT_SETTINGS } from '../data/restaurantConfig';
import type {
  ExternalItemStatusUpdate,
  ExternalOrderClosePayload,
  LocalNotification,
  TableSessionState,
} from '../types/menu';
import { applyItemStatusUpdate, applyOrderClosedUpdate } from '../utils/orders';
import { loadTableSession, saveTableSession } from './storage';

/**
 * واجهة محلية مستقلة وجاهزة لاستقبال تحديثات حالة الأصناف وإغلاق الفاتورة
 * القادمة مستقبلاً من نظام QREZA Restaurant (Backend / Realtime).
 *
 * تنبيه: لا يوجد اتصال حقيقي حالياً مع جهاز الكاشير؛
 * تعمل هذه الدوال محلياً داخل المتصفح نفسه فقط (وتزامن التبويبات على نفس الجهاز عبر حدث storage).
 */

export function receiveItemStatusUpdate(
  tableId: string,
  update: ExternalItemStatusUpdate
): {
  ok: boolean;
  changed: boolean;
  notification: LocalNotification | null;
  session: TableSessionState;
  error?: string;
} {
  const current = loadTableSession(tableId);
  const applied = applyItemStatusUpdate(current, update, RESTAURANT_SETTINGS);

  if (!applied.changed) {
    return {
      ok: true,
      changed: false,
      notification: null,
      session: applied.session,
    };
  }

  const saved = saveTableSession(applied.session);
  return {
    ok: saved.ok,
    changed: true,
    notification: applied.notificationCreated,
    session: applied.session,
    error: saved.error,
  };
}

export function receiveOrderClosedUpdate(
  tableId: string,
  payload: ExternalOrderClosePayload
): {
  ok: boolean;
  changed: boolean;
  session: TableSessionState;
  error?: string;
} {
  const current = loadTableSession(tableId);
  const applied = applyOrderClosedUpdate(current, payload);

  if (!applied.changed) {
    return { ok: true, changed: false, session: applied.session };
  }

  const saved = saveTableSession(applied.session);
  return {
    ok: saved.ok,
    changed: true,
    session: applied.session,
    error: saved.error,
  };
}

export interface QrezaLocalTestBridge {
  getSession: () => TableSessionState;
  applyItemStatus: (update: ExternalItemStatusUpdate) => ReturnType<typeof receiveItemStatusUpdate>;
  closeOrder: (payload: ExternalOrderClosePayload) => ReturnType<typeof receiveOrderClosedUpdate>;
}

declare global {
  interface Window {
    __QREZA_LOCAL_TEST__?: QrezaLocalTestBridge;
  }
}

/**
 * ربط أداة اختبار محلية غير مرئية للزائر داخل window.__QREZA_LOCAL_TEST__
 * لمحاكاة وصول تحديثات المطعم من وحدة التحكم (DevTools) دون إضافة أزرار إدارية في الواجهة.
 */
export function registerLocalTestBridge(
  tableId: string,
  onApplied: (nextSession: TableSessionState, message?: string) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  const bridge: QrezaLocalTestBridge = {
    getSession: () => loadTableSession(tableId),
    applyItemStatus: (update) => {
      const result = receiveItemStatusUpdate(tableId, update);
      if (result.ok && result.changed) {
        onApplied(
          result.session,
          result.notification?.message ?? 'تم تحديث حالة الصنف محلياً'
        );
      }
      return result;
    },
    closeOrder: (payload) => {
      const result = receiveOrderClosedUpdate(tableId, payload);
      if (result.ok && result.changed) {
        onApplied(
          result.session,
          'تم إغلاق الفاتورة السابقة وحفظها في السجل التاريخي (محاكاة محلية)'
        );
      }
      return result;
    },
  };

  window.__QREZA_LOCAL_TEST__ = bridge;
  return () => {
    if (window.__QREZA_LOCAL_TEST__ === bridge) {
      delete window.__QREZA_LOCAL_TEST__;
    }
  };
}
