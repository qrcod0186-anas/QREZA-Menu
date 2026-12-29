import {
  getSessionClosingSubtitle,
  SESSION_CLOSING_TITLE,
} from '../../utils/sessionExit';

interface SessionClosingOverlayProps {
  secondsLeft: 1 | 2 | 3;
}

export function SessionClosingOverlay({
  secondsLeft,
}: SessionClosingOverlayProps) {
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="qreza-session-closing-title"
      aria-describedby="qreza-session-closing-subtitle"
      className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/95 backdrop-blur-md p-6"
    >
      <div className="w-full max-w-sm rounded-3xl border border-gold/40 bg-slatePanel px-6 py-8 text-center shadow-[0_25px_80px_rgba(0,0,0,0.95)] flex flex-col items-center gap-5">
        <div
          aria-live="assertive"
          aria-atomic="true"
          className="w-24 h-24 rounded-full border-2 border-gold bg-gold/10 flex items-center justify-center shadow-[0_0_30px_rgba(212,175,55,0.2)]"
        >
          <span className="text-5xl font-bold text-gold tabular-nums leading-none">
            {secondsLeft}
          </span>
        </div>

        <div className="flex flex-col gap-2">
          <h2
            id="qreza-session-closing-title"
            className="text-xl font-bold text-white"
          >
            {SESSION_CLOSING_TITLE}
          </h2>
          <p
            id="qreza-session-closing-subtitle"
            className="text-sm text-neutral-300 leading-relaxed"
          >
            {getSessionClosingSubtitle(secondsLeft)}
          </p>
        </div>
      </div>
    </div>
  );
}
