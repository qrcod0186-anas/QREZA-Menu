import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = (import.meta.env?.VITE_SUPABASE_URL ?? '').trim();
const supabaseAnonKey = (import.meta.env?.VITE_SUPABASE_ANON_KEY ?? '').trim();

export function isSupabaseConfigured(): boolean {
  return Boolean(
    supabaseUrl &&
      supabaseAnonKey &&
      /^https?:\/\//i.test(supabaseUrl)
  );
}

let cachedClient: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured()) {
    throw new Error(
      'إعدادات الاتصال بقاعدة البيانات (VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY) غير مكتملة.'
    );
  }
  if (!cachedClient) {
    cachedClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: 'qreza_menu_supabase_auth',
      },
      realtime: {
        params: {
          eventsPerSecond: 10,
        },
      },
    });
  }
  return cachedClient;
}

export interface AnonymousAuthResult {
  session: Session;
  authUid: string;
  isNew: boolean;
}

let pendingAuthPromise: Promise<AnonymousAuthResult> | null = null;

/**
 * ضمان وجود جلسة Anonymous Auth مستمرة على نفس الجهاز.
 * لا تستبدل هوية المستخدم الحالية إذا كانت موجودة في التخزين.
 */
export async function ensureAnonymousAuth(): Promise<AnonymousAuthResult> {
  if (pendingAuthPromise) {
    return pendingAuthPromise;
  }

  pendingAuthPromise = (async () => {
    const client = getSupabaseClient();

    const { data: existingData, error: sessionError } =
      await client.auth.getSession();

    if (sessionError) {
      throw new Error('تعذر التحقق من جلسة الاتصال الآمنة.');
    }

    if (existingData.session?.user?.id) {
      return {
        session: existingData.session,
        authUid: existingData.session.user.id,
        isNew: false,
      };
    }

    const { data: signInData, error: signInError } =
      await client.auth.signInAnonymously();

    if (signInError || !signInData.session?.user?.id) {
      throw new Error(
        signInError?.message ||
          'تعذر إنشاء جلسة زائر مجهولة آمنة. يرجى المحاولة مجدداً.'
      );
    }

    return {
      session: signInData.session,
      authUid: signInData.session.user.id,
      isNew: true,
    };
  })().finally(() => {
    pendingAuthPromise = null;
  });

  return pendingAuthPromise;
}

/**
 * مزامنة رمز الجلسة مع عميل Realtime للقنوات الخاصة.
 */
export async function syncRealtimeAuth(): Promise<void> {
  if (!isSupabaseConfigured()) return;
  const client = getSupabaseClient();
  const { data } = await client.auth.getSession();
  if (data.session?.access_token) {
    await client.realtime.setAuth(data.session.access_token);
  }
}
