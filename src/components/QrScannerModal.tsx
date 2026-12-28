import jsQR from 'jsqr';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isCameraScanningSupported,
  isTorchSupported,
  mapCameraError,
  QrScanLock,
  stopMediaStream,
} from '../utils/qrScanner';
import {
  createCameraScanSignal,
  type FreshQrScanSignal,
} from '../services/sessionService';
import { extractQrezaQrToken } from '../utils/tableResolver';

interface QrScannerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onScanSuccess: (token: string, scanSignal: FreshQrScanSignal) => void;
}

type ScannerStatus = 'starting' | 'scanning' | 'error';

export function QrScannerModal({
  isOpen,
  onClose,
  onScanSuccess,
}: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const activeRunIdRef = useRef(0);
  const scanLockRef = useRef(new QrScanLock());
  const permissionStatusRef = useRef<PermissionStatus | null>(null);
  const onScanSuccessRef = useRef(onScanSuccess);

  useEffect(() => {
    onScanSuccessRef.current = onScanSuccess;
  }, [onScanSuccess]);

  const [status, setStatus] = useState<ScannerStatus>('starting');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [scanHintError, setScanHintError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  const stopCameraResources = useCallback(() => {
    activeRunIdRef.current += 1;

    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }

    if (trackRef.current) {
      trackRef.current.onended = null;
      trackRef.current = null;
    }

    if (streamRef.current) {
      stopMediaStream(streamRef.current);
      streamRef.current = null;
    }

    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
      } catch {
        // تجاهل
      }
    }

    if (permissionStatusRef.current) {
      permissionStatusRef.current.onchange = null;
      permissionStatusRef.current = null;
    }

    setTorchSupported(false);
    setTorchOn(false);
  }, []);

  const handleClose = useCallback(() => {
    stopCameraResources();
    onClose();
  }, [onClose, stopCameraResources]);

  const startScanner = useCallback(async () => {
    stopCameraResources();
    const runId = activeRunIdRef.current;
    scanLockRef.current.reset();
    setScanHintError(null);
    setErrorMessage(null);

    if (!isCameraScanningSupported()) {
      setStatus('error');
      setErrorMessage(
        'هذا المتصفح لا يدعم مسح رمز QR عبر الكاميرا. يرجى استخدام كاميرا الهاتف أو متصفح حديث عبر HTTPS.'
      );
      return;
    }

    setStatus('starting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
        },
        audio: false,
      });

      if (activeRunIdRef.current !== runId) {
        stopMediaStream(stream);
        return;
      }

      streamRef.current = stream;
      const videoTrack = stream.getVideoTracks()[0] ?? null;
      trackRef.current = videoTrack;

      if (videoTrack) {
        videoTrack.onended = () => {
          if (activeRunIdRef.current !== runId) return;
          stopCameraResources();
          setStatus('error');
          setErrorMessage(
            'توقف بث الكاميرا بشكل مفاجئ. يرجى إعادة المحاولة.'
          );
        };
        setTorchSupported(isTorchSupported(videoTrack));
      }

      // متابعة تغيّر صلاحية الكاميرا إن كان المتصفح يدعم Permissions API
      if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
        try {
          const perm = await navigator.permissions.query({
            name: 'camera' as PermissionName,
          });
          if (activeRunIdRef.current === runId) {
            permissionStatusRef.current = perm;
            perm.onchange = () => {
              if (activeRunIdRef.current !== runId) return;
              if (perm.state === 'denied') {
                stopCameraResources();
                setStatus('error');
                setErrorMessage(
                  'تم إلغاء إذن استخدام الكاميرا. يرجى تفعيله من إعدادات المتصفح ثم إعادة المحاولة.'
                );
              }
            };
          }
        } catch {
          // بعض المتصفحات المحمولة (مثل iOS Safari) لا تدعم استعلام صلاحية الكاميرا
        }
      }

      const video = videoRef.current;
      if (!video || activeRunIdRef.current !== runId) {
        stopMediaStream(stream);
        return;
      }

      video.srcObject = stream;
      video.setAttribute('playsinline', 'true');
      video.muted = true;
      await video.play();

      if (activeRunIdRef.current !== runId) {
        stopMediaStream(stream);
        return;
      }

      setStatus('scanning');

      const scanFrame = () => {
        if (activeRunIdRef.current !== runId) return;

        const vid = videoRef.current;
        const canvas = canvasRef.current;

        if (vid && canvas && vid.readyState >= vid.HAVE_ENOUGH_DATA) {
          const width = vid.videoWidth;
          const height = vid.videoHeight;

          if (width > 0 && height > 0) {
            if (canvas.width !== width || canvas.height !== height) {
              canvas.width = width;
              canvas.height = height;
            }
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            if (ctx) {
              try {
                ctx.drawImage(vid, 0, 0, width, height);
                const imageData = ctx.getImageData(0, 0, width, height);
                const decoded = jsQR(imageData.data, width, height, {
                  inversionAttempts: 'attemptBoth',
                });

                if (decoded?.data) {
                  const extracted = extractQrezaQrToken(decoded.data);
                  if (extracted.ok) {
                    if (scanLockRef.current.tryAcquireSuccessLock()) {
                      stopCameraResources();
                      const scanSignal = createCameraScanSignal(extracted.token);
                      onScanSuccessRef.current(extracted.token, scanSignal);
                      return;
                    }
                  } else if (
                    scanLockRef.current.shouldReportInvalid(decoded.data)
                  ) {
                    setScanHintError(extracted.error);
                  }
                }
              } catch {
                // تجاهل فشل قراءة إطار واحد واستمر بالمسح
              }
            }
          }
        }

        rafIdRef.current = window.requestAnimationFrame(scanFrame);
      };

      rafIdRef.current = window.requestAnimationFrame(scanFrame);
    } catch (err) {
      if (activeRunIdRef.current !== runId) return;
      stopCameraResources();
      const mapped = mapCameraError(err);
      setStatus('error');
      setErrorMessage(mapped.message);
    }
  }, [stopCameraResources]);

  useEffect(() => {
    if (!isOpen) {
      stopCameraResources();
      return;
    }

    void startScanner();

    return () => {
      stopCameraResources();
    };
  }, [isOpen, startScanner, stopCameraResources]);

  const handleToggleTorch = async () => {
    const track = trackRef.current;
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
      setTorchOn(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/88 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-label="مسح رمز QR بالكاميرا"
    >
      <div className="w-full max-w-[420px] bg-obsidian border border-gold/45 rounded-3xl shadow-2xl overflow-hidden flex flex-col fade-slide-in">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gold/25 bg-charcoal/85">
          <div className="flex items-center gap-2">
            <i className="fa-solid fa-camera text-gold" />
            <h2 className="text-base font-bold text-gold-gradient">
              مسح QR بالكاميرا
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {torchSupported && status === 'scanning' && (
              <button
                type="button"
                onClick={() => void handleToggleTorch()}
                aria-label={torchOn ? 'إطفاء الفلاش' : 'تشغيل الفلاش'}
                className={`w-8 h-8 rounded-full border flex items-center justify-center transition-all ${
                  torchOn
                    ? 'bg-gold text-obsidian border-gold'
                    : 'bg-obsidian border-gold/30 text-gold-light hover:border-gold'
                }`}
              >
                <i className="fa-solid fa-bolt text-xs" />
              </button>
            )}
            <button
              type="button"
              onClick={handleClose}
              aria-label="إغلاق الماسح"
              className="w-8 h-8 rounded-full bg-obsidian border border-gold/30 text-neutral-300 hover:text-gold flex items-center justify-center"
            >
              <i className="fa-solid fa-xmark" />
            </button>
          </div>
        </div>

        <div className="p-4 space-y-3">
          <div className="relative w-full aspect-square rounded-2xl overflow-hidden bg-black border border-gold/30 flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              className={`w-full h-full object-cover ${
                status === 'error' ? 'hidden' : 'block'
              }`}
            />
            <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

            {status === 'starting' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/75 text-gold-light gap-3 px-6 text-center">
                <i className="fa-solid fa-circle-notch fa-spin text-2xl text-gold" />
                <span className="text-xs font-bold">جاري تشغيل الكاميرا...</span>
              </div>
            )}

            {status === 'scanning' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="relative w-56 h-56 rounded-2xl border border-gold/35 shadow-[0_0_0_9999px_rgba(0,0,0,0.42)]">
                  <span className="absolute -top-0.5 -right-0.5 w-7 h-7 border-t-[3px] border-r-[3px] border-gold rounded-tr-xl" />
                  <span className="absolute -top-0.5 -left-0.5 w-7 h-7 border-t-[3px] border-l-[3px] border-gold rounded-tl-xl" />
                  <span className="absolute -bottom-0.5 -right-0.5 w-7 h-7 border-b-[3px] border-r-[3px] border-gold rounded-br-xl" />
                  <span className="absolute -bottom-0.5 -left-0.5 w-7 h-7 border-b-[3px] border-l-[3px] border-gold rounded-bl-xl" />
                </div>
              </div>
            )}

            {status === 'error' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center bg-charcoal/95 text-center px-6 gap-3">
                <div className="w-12 h-12 rounded-2xl bg-red-500/15 border border-red-500/40 text-red-300 flex items-center justify-center text-xl">
                  <i className="fa-solid fa-video-slash" />
                </div>
                <p className="text-xs text-neutral-200 leading-relaxed">
                  {errorMessage}
                </p>
              </div>
            )}
          </div>

          {status === 'scanning' && !scanHintError && (
            <p className="text-[11px] text-neutral-300 text-center leading-relaxed">
              وجّه الكاميرا نحو رمز QR الموجود على طاولتك ليتم فتح المنيو تلقائيًا.
            </p>
          )}

          {scanHintError && status === 'scanning' && (
            <div className="px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-[11px] flex items-start gap-2">
              <i className="fa-solid fa-circle-exclamation shrink-0 mt-0.5" />
              <span className="leading-relaxed">{scanHintError}</span>
            </div>
          )}

          <div className="flex gap-2 pt-1">
            {status === 'error' && (
              <button
                type="button"
                onClick={() => void startScanner()}
                className="flex-1 py-2.5 px-4 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-xs font-extrabold hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-2 shadow-lg"
              >
                <i className="fa-solid fa-rotate-right" />
                <span>إعادة المحاولة</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleClose}
              className={`${
                status === 'error' ? 'flex-1' : 'w-full'
              } py-2.5 px-4 rounded-xl bg-charcoal border border-gold/40 text-gold-light text-xs font-bold hover:bg-gold/15 active:scale-95 transition-all`}
            >
              إغلاق الكاميرا
            </button>
          </div>

          <p className="text-[10px] text-neutral-500 text-center">
            تُعالج الكاميرا محليًا داخل المتصفح فقط ولا يتم حفظ أي صور أو فيديو.
          </p>
        </div>
      </div>
    </div>
  );
}
