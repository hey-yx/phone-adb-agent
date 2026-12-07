import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export const MODAL_CLOSE_MS = 150;

export type ModalPhase = "closed" | "open" | "closing";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean(window.matchMedia) &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Manages mount/unmount lifecycle for a modal backed by a nullable state value,
 * keeping the last non-null value rendered during the 150ms closing animation.
 */
export function useModalPresence<T>(value: T | null): {
  rendered: T | null;
  phase: ModalPhase;
} {
  const [cachedValue, setCachedValue] = useState<T | null>(value);
  const [phase, setPhase] = useState<ModalPhase>(value ? "open" : "closed");
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const phaseRef = useRef<ModalPhase>(phase);
  const cachedRef = useRef<T | null>(cachedValue);
  phaseRef.current = phase;
  cachedRef.current = cachedValue;

  useEffect(() => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }

    if (value !== null) {
      const wasClosed = !cachedRef.current;
      setCachedValue(value);
      if (!wasClosed && phaseRef.current === "open") {
        return;
      }
      if (prefersReducedMotion()) {
        setPhase("open");
        return;
      }
      setPhase("closed");
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setPhase("open");
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        if (raf2) cancelAnimationFrame(raf2);
      };
    }

    if (!cachedRef.current) {
      setPhase("closed");
      return;
    }

    if (prefersReducedMotion()) {
      setCachedValue(null);
      setPhase("closed");
      return;
    }

    setPhase("closing");
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null;
      setCachedValue(null);
      setPhase("closed");
    }, MODAL_CLOSE_MS);

    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current);
        closeTimerRef.current = null;
      }
    };
  }, [value]);

  return { rendered: value ?? cachedValue, phase };
}

export interface BaseModalProps {
  open: boolean;
  phase: ModalPhase;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  footer?: ReactNode;
  footerSingle?: boolean;
  className?: string;
  backdropId?: string;
  titleId?: string;
  subtitleId?: string;
  subtitleClassName?: string;
  bodyId?: string;
  autoFocusInput?: boolean;
  customLayout?: boolean;
  children: ReactNode;
}

export function BaseModal({
  open,
  phase,
  onClose,
  title,
  subtitle,
  footer,
  footerSingle = false,
  className = "",
  backdropId,
  titleId,
  subtitleId,
  subtitleClassName = "",
  bodyId,
  autoFocusInput = false,
  customLayout = false,
  children,
}: BaseModalProps) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const pointerDownOnBackdropRef = useRef(false);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      if (typeof document !== "undefined") {
        openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      }
    }
    prevOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (phase === "open") {
      const target = autoFocusInput
        ? modalRef.current?.querySelector<HTMLElement>(
            "input:not([disabled]):not([type='hidden']), textarea:not([disabled]), select:not([disabled])",
          )
        : null;
      if (target) {
        target.focus();
      } else {
        closeBtnRef.current?.focus();
      }
    } else if (phase === "closed" && openerRef.current) {
      openerRef.current.focus();
      openerRef.current = null;
    }
  }, [phase, autoFocusInput]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === "Tab" && modalRef.current) {
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null);
        if (!focusables.length) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (e.shiftKey) {
          if (!active || active === first || !modalRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !modalRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (typeof document === "undefined" || (!open && phase === "closed")) return null;

  const stateClass = phase === "open" ? " is-open" : phase === "closing" ? " is-closing" : "";
  const modalClass = className ? `bx-modal ${className}${stateClass}` : `bx-modal${stateClass}`;
  const subClass = subtitleClassName ? `bx-modal-sub ${subtitleClassName}` : "bx-modal-sub";

  return createPortal(
    <div
      className={`bx-modal-backdrop${stateClass}`}
      id={backdropId}
      onPointerDown={(e) => {
        pointerDownOnBackdropRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const startedOnBackdrop = pointerDownOnBackdropRef.current;
        pointerDownOnBackdropRef.current = false;
        if (startedOnBackdrop && e.target === e.currentTarget && phase === "open") {
          onClose();
        }
      }}
    >
      <div
        ref={modalRef}
        className={modalClass}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="bx-modal-head">
          <div className="bx-modal-head-text">
            <h2 className="bx-modal-title" id={titleId}>
              {title}
            </h2>
            {subtitle ? (
              <div className={subClass} id={subtitleId}>
                {subtitle}
              </div>
            ) : null}
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className="bx-modal-close"
            onClick={onClose}
            aria-label="关闭弹窗"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        {customLayout ? (
          children
        ) : (
          <>
            <div className="bx-modal-body" id={bodyId}>
              {children}
            </div>

            {footer ? (
              <div className={footerSingle ? "bx-modal-footer is-single" : "bx-modal-footer"}>
                {footer}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
